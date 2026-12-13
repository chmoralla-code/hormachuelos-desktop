// Step 2 of a purchase, as a page rather than a sheet.
//
// pay.html renders the payment methods for the chosen plan, the receipt upload and the
// "Done paying" confirmation. track.html lists the orders this browser and this
// account have sent. Both pages share this one script; each wires only the
// parts it actually carries, so a page never has to fake a view it doesn't use.
//
// QR Ph is how a plan is paid for, and it pays with GCash, Maya or any bank
// app. PayPal stays as the fallback for cards and buyers abroad: it is "send it
// then show us the photo", so it needs the receipt, the email and a human.
// QR Ph is "let PayMongo take it": the order is created first, the gateway is
// asked for a payment page, and the plan arrives on its own when the money
// lands. Nothing here decides that - the webhook does, in the database.
//
// Nothing secret lives here. The order is created by a database function that
// decides the price itself, the PayMongo secret key lives only in the edge
// function, and the receipt lands in a bucket that only the admin can open.
import { supabase, SUPABASE_URL } from "./auth.js?v=7";

// The prices below are a fallback, not the truth. The dashboard owns them
// (admin_settings.plan_prices) and config.js publishes what it reads on
// window.HORMA_CONFIG, which adoptPrices() takes over. What a buyer is actually
// charged is decided by create_order() from that same setting, so the page and
// the order can never disagree about the number.
const PLANS = {
  plus: { label: "Plus", price: 280, qr: "assets/gcash/plus.jpg" },
  pro: { label: "Plus", price: 560, qr: "assets/gcash/pro.jpg" },
  // No GCash picture: the Roblox plan is paid with QR Ph, priced per order.
  roblox: { label: "Roblox", price: 999, qr: "" },
  pro5x: { label: "Pro", price: 1400, qr: "assets/gcash/pro5x.jpg" },
  pro10x: { label: "Max 5x", price: 2800, qr: "assets/gcash/pro10x.jpg" },
  // No GCash picture of their own: Max 10x and 20x are paid with QR Ph, priced per order.
  pro20x: { label: "Max 10x", price: 5600, qr: "" },
  max20x: { label: "Max 20x", price: 11200, qr: "" },
};

/** The QR pictures shipped with the site, for tiers the dashboard gave none. */
const BUILT_IN_QR = Object.fromEntries(
  Object.entries(PLANS).map(([id, entry]) => [id, entry.qr])
);

/** How long the pay page waits for the plan list before giving up on a plan. */
const PLAN_LIST_WAIT_MS = 5000;

/** Where a buyer with a problem reaches a human. */
const SUPPORT_URL = "https://www.facebook.com/profile.php?id=61584774638218";

/**
 * PayPal, the fallback for cards and buyers abroad. The handle is the only
 * thing to fill in: while it is empty the page offers QR Ph alone, so a deploy
 * can never show a PayPal button that leads nowhere. The amount
 * rides in the link, in pesos, so the buyer never types a price.
 */
const PAYPAL_HANDLE = "cyrhiel";
const PAYPAL_CURRENCY = "PHP";

/**
 * QR Ph, straight from PayMongo. This page never sees a key: it asks the edge
 * function, which holds one, and gets back the address of a payment page. The
 * path is Supabase's own, so it needs no configuration here.
 */
const PAYMONGO_CHECKOUT_URL = `${SUPABASE_URL}/functions/v1/paymongo-checkout`;

/**
 * Cards, through Dodo Payments (in US dollars). Off for buyers until Dodo
 * approves the account; "?card=1" shows the tile for testing, and while Dodo
 * is in test mode the server only lets admins through.
 */
const CARD_ON = false;
const CARD_SHOWN = CARD_ON || new URLSearchParams(location.search).get("card") === "1";
const DODO_CHECKOUT_URL = `${SUPABASE_URL}/functions/v1/dodo-checkout`;

/** The pay link for a plan, or empty while PayPal is not set up yet. */
function paypalLink(entry) {
  if (!PAYPAL_HANDLE || !entry) return "";
  return `https://paypal.me/${PAYPAL_HANDLE}/${entry.price}${PAYPAL_CURRENCY}`;
}

/** Order ids this browser sent, so the tracker can pick them up later. */
const ORDER_KEY = "horma-orders";
const ORDER_KEEP = 12;
const MAX_BYTES = 8 * 1024 * 1024;
const POLL_MS = 15000;

/** Pictures the bucket accepts, mapped to the extension the file gets. */
const EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heic",
};

const peso = (amount) => "₱" + Number(amount).toLocaleString("en-PH");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A v4 uuid without needing a secure context first. */
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function when(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function statusWords(status) {
  if (status === "approved") return "Approved";
  if (status === "rejected") return "Not accepted";
  return "Pending review";
}

/** The words the tracker uses for a QR Ph order, which no human decides. */
function methodWords(name) {
  if (name === "paymongo") return "QR Ph";
  if (name === "paypal") return "PayPal";
  if (name === "dodo") return "Card";
  if (name === "gcash") return "GCash";
  return "";
}
// ── what this browser remembers ────────────────────────────────────────────

function localOrders() {
  try {
    const rows = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "[]");
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function remember(order) {
  const rows = localOrders().filter((row) => row.id !== order.id);
  rows.unshift({
    id: order.id,
    email: order.email,
    plan: order.plan,
    amount: order.amount_php,
    at: order.created_at,
  });
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(rows.slice(0, ORDER_KEEP)));
  } catch {
    // Private mode: the order is still placed, it just is not remembered here.
  }
}

// ── the page ───────────────────────────────────────────────────────────────

/** pay.html carries the first; track.html carries the second. */
const page = document.querySelector("[data-pay-page]");
const tracker = document.querySelector("[data-track-page]");
const root = page ?? tracker;

let parts = {};
let planId = null;
let session = null;
let poller = 0;
let watching = false;
let busy = false;
let lastEmail = "";
let shownOrder = null;
/** Which way this buyer is paying: card first when cards are on, else QR Ph; paypal as the fallback. */
let method = CARD_SHOWN ? "card" : "paymongo";
/** Pesos per US dollar for card payments (dodo_usd_rate), read once when cards show. */
let usdRate = 0;
/** The wallet or bank the buyer picked; QuickPay makes the QR for it. */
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

/**
 * Take the dashboard's prices, if config.js has them. Returns whether anything
 * moved, so the caller only repaints when it needs to.
 */
function adoptPrices() {
  let moved = adoptPlanList();
  const live = window.HORMA_CONFIG?.prices;
  if (!live) return moved;
  for (const [plan, entry] of Object.entries(PLANS)) {
    const amount = Number(live[plan]);
    if (!Number.isInteger(amount) || amount <= 0 || amount === entry.price) continue;
    entry.price = amount;
    moved = true;
  }
  return moved;
}

/**
 * The dashboard's tiers, once config.js has them: new ones become buyable
 * here, a hidden one stops being, and each takes the QR the dashboard gave it
 * (or the picture shipped with the site, for the four original tiers).
 */
function adoptPlanList() {
  const list = window.HORMA_CONFIG?.plans;
  if (!Array.isArray(list) || list.length === 0) return false;
  const live = new Set();
  let moved = false;
  for (const plan of list) {
    const amount = Number(plan?.amount);
    if (!plan?.id || !Number.isInteger(amount) || amount <= 0) continue;
    live.add(plan.id);
    const next = {
      label: plan.label || plan.id,
      price: amount,
      qr: plan.qr_url || BUILT_IN_QR[plan.id] || "",
    };
    const now = PLANS[plan.id];
    if (!now || now.label !== next.label || now.price !== next.price || now.qr !== next.qr) {
      PLANS[plan.id] = next;
      moved = true;
    }
  }
  for (const id of Object.keys(PLANS)) {
    if (!live.has(id)) {
      delete PLANS[id];
      moved = true;
    }
  }
  return moved;
}

/**
 * The numbers on screen after a price moved. Only the numbers: a receipt
 * already chosen or an email already typed must survive this, so the view is
 * never reset here.
 */
function repaintPrices() {
  const entry = PLANS[planId];
  if (!planId || !entry) return;
  if (parts.pill) parts.pill.textContent = entry.label;
  if (parts.price) parts.price.textContent = peso(entry.price);
  if (parts.ppLink) parts.ppLink.href = paypalLink(entry);
  if (parts.ppAmount) parts.ppAmount.textContent = peso(entry.price);
  paintSummary(entry);
  paintMethod();
}

/**
 * The order summary beside the payment: the total, and what the plan includes
 * as the dashboard's plan list words it.
 */
function paintSummary(entry) {
  if (parts.total) parts.total.textContent = peso(entry.price);
  void refreshAccountPrice();
  if (!parts.features) return;
  const plan = (window.HORMA_CONFIG?.plans || []).find((item) => item?.id === planId);
  const features = (plan?.features || [])
    .filter((feature) => typeof feature === "string" && feature.trim())
    .slice(0, 6);
  parts.features.replaceChildren(
    ...features.map((feature) => {
      const item = document.createElement("li");
      item.textContent = feature;
      return item;
    })
  );
  parts.features.hidden = features.length === 0;
}

/**
 * The signed-in buyer's own price for this plan (my_checkout_price): a friend's
 * invite takes 10% off a first plan, a Lite buyer's ₱99 comes off their first
 * bigger plan, and AI credit comes off on top. Only
 * QR Ph orders are priced this way, so PayPal keeps the list price.
 */
let accountPrice = null;
let accountPriceFor = "";

async function refreshAccountPrice() {
  const key = `${session?.user?.id ?? ""}:${planId ?? ""}`;
  if (key === accountPriceFor) return paintAccountPrice();
  accountPriceFor = key;
  accountPrice = null;
  if (session?.user && planId) {
    const { data } = await supabase.rpc("my_checkout_price", { p_plan: planId });
    if (key !== accountPriceFor) return;
    if (data && Number(data.total_php) < Number(data.list_php)) accountPrice = data;
  }
  paintAccountPrice();
}

function paintAccountPrice() {
  const lines = parts.total?.closest(".sum-lines");
  if (!lines) return;
  lines.querySelectorAll(".sum-ref").forEach((row) => row.remove());
  const entry = PLANS[planId];
  const priced = accountPrice && (method === "paymongo" || method === "card");
  if (!priced) {
    if (entry) {
      parts.total.textContent = peso(entry.price);
      if (parts.pmAmount) parts.pmAmount.textContent = peso(entry.price);
      if (parts.cardAmount) parts.cardAmount.textContent = peso(entry.price);
    }
    paintBigTotal(entry?.price);
    return;
  }
  const totalRow = parts.total.closest(".sum-total");
  const add = (label, amount) => {
    const row = el("div", "sum-line sum-ref");
    row.append(el("span", null, label), el("span", null, `-${peso(amount)}`));
    lines.insertBefore(row, totalRow);
  };
  if (Number(accountPrice.discount_php) > 0) add("Friend's invite (10% off)", accountPrice.discount_php);
  if (Number(accountPrice.lite_php) > 0) add("Your Lite plan counts", accountPrice.lite_php);
  if (Number(accountPrice.credit_php) > 0) add("AI credit", accountPrice.credit_php);
  parts.total.textContent = peso(accountPrice.total_php);
  if (parts.pmAmount) parts.pmAmount.textContent = peso(accountPrice.total_php);
  if (parts.cardAmount) parts.cardAmount.textContent = peso(accountPrice.total_php);
  paintBigTotal(accountPrice.total_php);
}

/** The large total on the summary and, for a card, the dollars Dodo will charge. */
function paintBigTotal(php) {
  if (parts.sumBig && php != null) parts.sumBig.textContent = peso(php);
  // Same rounding as dodo-checkout: up to the cent, so the page never shows less.
  const usd = usdRate > 0 && php ? `$${(Math.ceil((Number(php) * 100) / usdRate) / 100).toFixed(2)}` : "";
  if (parts.cardUsd) parts.cardUsd.textContent = usd ? `${usd} USD - Visa, Mastercard and more` : "Charged in US dollars";
  // The card button says what the card is really charged.
  if (parts.cardAmount && usd) parts.cardAmount.textContent = usd;
  if (parts.sumUsd) {
    parts.sumUsd.textContent = usd ? `${usd} USD by card` : "";
    parts.sumUsd.hidden = !(usd && method === "card");
  }
}

async function loadUsdRate() {
  if (!CARD_SHOWN || usdRate) return;
  const { data } = await supabase.rpc("dodo_usd_rate");
  if (Number(data) > 0) {
    usdRate = Number(data);
    paintAccountPrice();
  }
}

const q = (selector) => (root ? root.querySelector(selector) : null);

/** Reach outside the card for the handful of things that live in the nav. */
const nav = (selector) => document.querySelector(selector);

function collect() {
  parts = {
    step: q("[data-step]"),
    title: q("[data-title]"),
    pill: q("[data-pill]"),
    price: q("[data-price]"),
    total: q("[data-total]"),
    features: q("[data-features]"),
    ppTab: q('[data-method="paypal"]'),
    cardTab: q('[data-method="card"]'),
    cardPane: q("[data-pay-card]"),
    cardGo: q("[data-card-go]"),
    cardAmount: q("[data-card-amount]"),
    cardError: q("[data-card-error]"),
    cardUsd: q("[data-card-usd]"),
    payOr: q("[data-pay-or]"),
    sumBig: q("[data-sum-big]"),
    sumUsd: q("[data-sum-usd]"),
    sumSecure: q("[data-sum-secure]"),
    channelTiles: [...root.querySelectorAll("[data-channel]")],
    paypalPane: q("[data-pay-paypal]"),
    paymongoPane: q("[data-pay-paymongo]"),
    pmIntro: q("[data-pm-intro]"),
    pmGo: q("[data-pm-go]"),
    pmAmount: q("[data-pm-amount]"),
    pmError: q("[data-pm-error]"),
    pmQr: q("[data-pm-qr]"),
    pmPlanLine: q("[data-pm-plan-line]"),
    pmRef: q("[data-pm-ref]"),
    pmStatus: q("[data-pm-status]"),
    pmStatusText: q("[data-pm-status-text]"),
    pmQrAmount: q("[data-pm-qr-amount]"),
    pmQrSub: q("[data-pm-qr-sub]"),
    pmOpen: q("[data-pm-open]"),
    pmFrame: q("[data-pm-frame]"),
    pmQrImg: q("[data-pm-qr-img]"),
    pmTimer: q("[data-pm-timer]"),
    pmQrMsg: q("[data-pm-qr-msg]"),
    pmCheck: q("[data-pm-check]"),
    pmDownload: q("[data-pm-download]"),
    pmRegen: q("[data-pm-regen]"),
    pmBack: q("[data-pm-back]"),
    cols: q("[data-pay-cols]"),
    side: q("[data-pay-side]"),
    ppLink: q("[data-pp-link]"),
    ppAmount: q("[data-pp-amount]"),
    ppAddress: q("[data-pp-address]"),
    drop: q("[data-drop]"),
    dropTitle: q("[data-drop-title]"),
    dropNote: q("[data-drop-note]"),
    file: q("[data-file]"),
    thumb: q("[data-thumb]"),
    email: q("[data-email]"),
    error: q("[data-error]"),
    done: q("[data-done]"),
    doneAccount: q("[data-done-account]"),
    orderId: q("[data-order-id]"),
    orderChip: q("[data-order-chip]"),
    orders: q("[data-orders]"),
    lookup: q("[data-lookup]"),
    findId: q("[data-find-id]"),
    findEmail: q("[data-find-email]"),
    trackError: q("[data-track-error]"),
  };
}

function wire() {
  // Payment, when this page is the payment one.
  if (parts.file) parts.file.addEventListener("change", () => void pickFile());
  if (parts.done) parts.done.addEventListener("click", () => void submit());
  if (parts.drop && parts.file) {
    parts.drop.addEventListener("click", () => {
      if (!parts.file.disabled) parts.file.click();
    });
  }
  if (parts.email) {
    parts.email.addEventListener("keydown", (event) => {
      if (event.key === "Enter") void submit();
    });
  }
  if (parts.ppTab) parts.ppTab.addEventListener("click", () => setMethod("paypal"));
  if (parts.cardTab) parts.cardTab.addEventListener("click", () => setMethod("card"));
  if (parts.cardGo) parts.cardGo.addEventListener("click", () => void startCard());
  for (const tile of parts.channelTiles) {
    tile.addEventListener("click", () => {
      channel = tile.dataset.channel || "qrph";
      setMethod("paymongo");
    });
  }
  if (parts.pmGo) parts.pmGo.addEventListener("click", () => void startPaymongo());
  if (parts.pmCheck) parts.pmCheck.addEventListener("click", () => void verifyPmOrder(true));
  if (parts.pmRegen) parts.pmRegen.addEventListener("click", () => void startPaymongo());
  if (parts.pmBack) parts.pmBack.addEventListener("click", () => resetPmQrStage());
  if (parts.pmRef) {
    parts.pmRef.addEventListener("click", () => {
      const code = pmOrder?.id || parts.pmRef?.textContent || "";
      if (!code || !parts.pmRef) return;
      navigator.clipboard?.writeText(code).then(() => {
        const prev = parts.pmRef.textContent;
        parts.pmRef.textContent = "Copied";
        window.setTimeout(() => {
          if (parts.pmRef) parts.pmRef.textContent = prev;
        }, 1200);
      });
    });
  }

  // The tracker, when this page is the tracker one.
  if (parts.lookup) {
    parts.lookup.addEventListener("submit", (event) => {
      event.preventDefault();
      void findOrder();
    });
  }
  for (const button of root.querySelectorAll("[data-refresh]")) {
    button.addEventListener("click", () => void fillTracker());
  }
  for (const button of root.querySelectorAll("[data-copy]")) {
    button.addEventListener("click", (event) => copyId(event.currentTarget));
  }

  // A tab that was asleep has stale status on screen the moment it wakes.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && pmOrder) void verifyPmOrder(false);
    if (!document.hidden && watching) void fillTracker();
  });
}

// ── the QR Ph flow ─────────────────────────────────────────────────────────

let pmOrder = null;
let pmPollTimer = 0;
let pmCountdownTimer = 0;
let pmPollInFlight = false;

function stopPmTimers() {
  if (pmPollTimer) {
    window.clearInterval(pmPollTimer);
    pmPollTimer = 0;
  }
  if (pmCountdownTimer) {
    window.clearInterval(pmCountdownTimer);
    pmCountdownTimer = 0;
  }
}

function resetPmQrStage() {
  stopPmTimers();
  pmOrder = null;
  pmPollInFlight = false;
  if (parts.pmIntro) parts.pmIntro.hidden = false;
  if (parts.pmQr) parts.pmQr.hidden = true;
  if (parts.pmFrame) parts.pmFrame.classList.remove("is-expired");
  if (parts.pmQrMsg) {
    parts.pmQrMsg.hidden = true;
    parts.pmQrMsg.textContent = "";
  }
  if (parts.pmCheck) {
    parts.pmCheck.hidden = false;
    parts.pmCheck.disabled = false;
    parts.pmCheck.textContent = "I’ve paid — check now";
  }
  if (parts.pmRegen) {
    parts.pmRegen.hidden = true;
    parts.pmRegen.disabled = false;
  }
}

function markPmQrExpired(message) {
  stopPmTimers();
  if (parts.pmStatus) parts.pmStatus.className = "pm-qr-status is-expired";
  if (parts.pmStatusText) parts.pmStatusText.textContent = "Expired";
  if (parts.pmTimer) parts.pmTimer.textContent = "Expired";
  if (parts.pmFrame) parts.pmFrame.classList.add("is-expired");
  if (parts.pmQrMsg) {
    parts.pmQrMsg.textContent = message;
    parts.pmQrMsg.hidden = false;
  }
  if (parts.pmCheck) parts.pmCheck.hidden = true;
  if (parts.pmRegen) parts.pmRegen.hidden = false;
}

async function verifyPmOrder(manual) {
  if (!pmOrder || pmPollInFlight) return;
  pmPollInFlight = true;
  if (manual && parts.pmCheck) {
    parts.pmCheck.disabled = true;
    parts.pmCheck.textContent = "Checking...";
    if (parts.pmQrMsg) parts.pmQrMsg.hidden = true;
  }
  try {
    const fresh = await supabase.auth.getSession();
    const token = fresh.data?.session?.access_token ?? session?.access_token;
    if (!token) return;

    const res = await fetch(PAYMONGO_CHECKOUT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "verify", order_id: pmOrder.id }),
    });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (manual && parts.pmQrMsg) {
        parts.pmQrMsg.textContent = answer?.error || "Could not check payment status yet.";
        parts.pmQrMsg.hidden = false;
      }
      return;
    }

    if (answer.status === "approved") {
      const doneOrder = {
        id: pmOrder.id,
        plan: answer.plan || pmOrder.plan,
        plan_label: answer.plan_label || pmOrder.planLabel,
        amount_php: answer.amount_php || pmOrder.amountPhp,
        method: "paymongo",
        status: "approved",
        created_at: new Date().toISOString(),
      };
      stopPmTimers();
      if (parts.pmStatus) parts.pmStatus.className = "pm-qr-status is-paid";
      if (parts.pmStatusText) parts.pmStatusText.textContent = "Payment confirmed";
      if (parts.doneAccount) {
        parts.doneAccount.href = `account.html?paid=1&order=${encodeURIComponent(doneOrder.id)}`;
        parts.doneAccount.hidden = false;
      }
      pmOrder = null;
      showDone(doneOrder);
      return;
    }

    if (answer.status === "expired" || answer.status === "cancelled") {
      markPmQrExpired("This QR code expired. Make a new one below.");
      return;
    }

    if (manual && parts.pmQrMsg) {
      parts.pmQrMsg.textContent =
        "Payment not received yet — if you just paid, give it a few seconds and it will confirm automatically.";
      parts.pmQrMsg.hidden = false;
    }
  } catch {
    if (manual && parts.pmQrMsg) {
      parts.pmQrMsg.textContent = "Can't reach the server — check your connection and try again.";
      parts.pmQrMsg.hidden = false;
    }
  } finally {
    pmPollInFlight = false;
    if (manual && parts.pmCheck && !parts.pmCheck.hidden) {
      parts.pmCheck.disabled = false;
      parts.pmCheck.textContent = "I’ve paid — check now";
    }
  }
}

function showPmQrStage(opts) {
  stopPmTimers();
  pmOrder = {
    id: opts.orderId,
    plan: opts.plan || planId,
    planLabel: opts.planLabel,
    amountPhp: opts.amountPhp,
  };
  setError("");
  if (parts.pmIntro) parts.pmIntro.hidden = true;
  if (parts.pmQr) parts.pmQr.hidden = false;
  // QR payments start at ₱100; a cheaper plan's extra pesos go to Balance.
  const extra = opts.pricePhp && opts.amountPhp > opts.pricePhp ? opts.amountPhp - opts.pricePhp : 0;
  if (parts.pmPlanLine) {
    parts.pmPlanLine.textContent =
      `${opts.planLabel} · 1 month` + (extra ? ` · ₱${extra} to Balance` : "");
  }
  if (parts.pmRef) parts.pmRef.textContent = opts.orderId;
  if (parts.pmQrAmount) parts.pmQrAmount.textContent = `${peso(opts.amountPhp)}.00`;
  if (parts.pmQrImg) parts.pmQrImg.src = opts.qrImageUrl;
  if (parts.pmQrSub) parts.pmQrSub.textContent = `Scan with ${CHANNEL_NAMES[opts.channel] || CHANNEL_NAMES.qrph}`;
  // On a phone the wallet can open straight to this payment.
  const appLink = /^(https?|[a-z][a-z0-9+.-]*):/i.test(opts.deeplink || "") && !/^javascript:/i.test(opts.deeplink) ? opts.deeplink : "";
  if (parts.pmOpen) {
    parts.pmOpen.hidden = !appLink || !matchMedia("(pointer: coarse)").matches;
    parts.pmOpen.href = appLink || "#";
    parts.pmOpen.textContent = `Open ${opts.channel && opts.channel !== "qrph" && opts.channel !== "banks" ? CHANNEL_NAMES[opts.channel] : "app"}`;
  }
  if (parts.pmDownload) {
    parts.pmDownload.href = opts.qrImageUrl;
    parts.pmDownload.download = `HORMACHUELOS-${opts.orderId}.png`;
  }
  if (parts.pmStatus) parts.pmStatus.className = "pm-qr-status is-waiting";
  if (parts.pmStatusText) parts.pmStatusText.textContent = "Waiting for payment";
  if (parts.pmFrame) parts.pmFrame.classList.remove("is-expired");
  if (parts.pmQrMsg) {
    parts.pmQrMsg.hidden = true;
    parts.pmQrMsg.textContent = "";
  }
  if (parts.pmCheck) {
    parts.pmCheck.hidden = false;
    parts.pmCheck.disabled = false;
    parts.pmCheck.textContent = "I’ve paid — check now";
  }
  if (parts.pmRegen) {
    parts.pmRegen.hidden = true;
    parts.pmRegen.disabled = false;
  }

  const expiresMs = opts.expiresAt ? new Date(opts.expiresAt).getTime() : Date.now() + 30 * 60_000;
  const paintCountdown = () => {
    const leftSec = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
    if (leftSec <= 0) {
      markPmQrExpired("This QR code expired. Make a new one below.");
      return false;
    }
    const mins = Math.floor(leftSec / 60);
    const secs = String(leftSec % 60).padStart(2, "0");
    if (parts.pmTimer) parts.pmTimer.textContent = `Expires in ${mins}:${secs}`;
    return true;
  };

  if (paintCountdown()) {
    pmCountdownTimer = window.setInterval(() => {
      if (!paintCountdown()) stopPmTimers();
    }, 1000);
    pmPollTimer = window.setInterval(() => {
      void verifyPmOrder(false);
    }, 3500);
  }
}

/**
 * In-site QR Ph gateway: creates the pending order in the database first (so
 * Postgres owns the exact amount and any referral/AI discounts), then asks
 * paymongo-checkout for a direct QR Ph Payment Intent code and polls live.
 */
async function startPaymongo() {
  const entry = PLANS[planId];
  if (busy || !planId || !entry || !parts.pmGo) return;

  const fresh = await supabase.auth.getSession();
  session = fresh.data?.session ?? null;
  if (!session?.user) return openAuthGate(planId);

  const email = (session.user.email ?? lastEmail).trim().toLowerCase();
  if (!email) return setError("Your account has no email on it - message us and we will sort it out.");

  busy = true;
  parts.pmGo.disabled = true;
  if (parts.pmRegen) parts.pmRegen.disabled = true;
  setError("Getting your QR code...", true);
  try {
    const { data: order, error } = await supabase.rpc("create_paymongo_order", {
      p_email: email,
      p_plan: planId,
    });
    if (error) return setError(orderWords(error));

    lastEmail = email;
    remember(order);

    const res = await fetch(PAYMONGO_CHECKOUT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "create", order_id: order.id, channel }),
    });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok) {
      return setError(
        answer?.error || "Could not make the QR code - please try again.",
      );
    }

    if (answer?.qr_image_url) {
      showPmQrStage({
        orderId: order.id,
        plan: answer.plan || planId,
        planLabel: answer.plan_label || entry.label,
        amountPhp: answer.amount_php ?? order.amount_php ?? entry.price,
        pricePhp: order.amount_php ?? entry.price,
        qrImageUrl: answer.qr_image_url,
        deeplink: answer.deeplink,
        channel: answer.channel || channel,
        expiresAt: answer.expires_at,
      });
      return;
    }

    if (answer?.checkout_url) {
      location.href = answer.checkout_url;
      return;
    }

    setError("Could not make the QR code - please try again.");
  } catch {
    setError("Can't reach the server - check your connection and try again.");
  } finally {
    busy = false;
    if (parts.pmGo) parts.pmGo.disabled = false;
    if (parts.pmRegen) parts.pmRegen.disabled = false;
  }
}

/**
 * Card checkout: the order is made and priced in pesos like a QR Ph one, then
 * dodo-checkout turns it into a Dodo Payments page and the buyer goes there.
 * They come back to account.html, which follows the order until it is on.
 */
async function startCard() {
  const entry = PLANS[planId];
  if (busy || !planId || !entry || !parts.cardGo) return;

  const fresh = await supabase.auth.getSession();
  session = fresh.data?.session ?? null;
  if (!session?.user) return openAuthGate(planId);

  const email = (session.user.email ?? lastEmail).trim().toLowerCase();
  if (!email) return setError("Your account has no email on it - message us and we will sort it out.");

  busy = true;
  parts.cardGo.disabled = true;
  setError("Opening the card page...", true);
  let leaving = false;
  try {
    const { data: order, error } = await supabase.rpc("create_paymongo_order", {
      p_email: email,
      p_plan: planId,
      p_method: "dodo",
    });
    if (error) return setError(orderWords(error));
    lastEmail = email;
    remember(order);

    const res = await fetch(DODO_CHECKOUT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ order_id: order.id }),
    });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok || !answer?.checkout_url) {
      return setError(answer?.error || "Could not open the card page - please try again.");
    }
    leaving = true;
    location.href = answer.checkout_url;
  } catch {
    setError("Can't reach the server - check your connection and try again.");
  } finally {
    busy = false;
    if (parts.cardGo && !leaving) parts.cardGo.disabled = false;
  }
}

// ── showing the views ──────────────────────────────────────────────────────

const HEADINGS = {
  pay: ["Step 2 - Payment", "Checkout"],
  done: ["Order placed", "Order placed"],
  track: ["Your orders", "Order status"],
  auth: ["Before you pay", "Create an account first"],
  switch: ["Before you switch", "Switching to a smaller plan"],
};

/** The pay heading follows the method the buyer has chosen. */
function payHeading() {
  return "Checkout";
}

function showView(name) {
  if (!root) return;
  for (const view of root.querySelectorAll("[data-view]")) {
    view.hidden = view.dataset.view !== name;
  }
  const words =
    name === "pay" ? [HEADINGS.pay[0], payHeading()] : HEADINGS[name] ?? HEADINGS.pay;
  if (parts.step) parts.step.textContent = words[0];
  if (parts.title) parts.title.textContent = words[1];
}

function setError(message, good) {
  const qrVisible = method === "paymongo" && parts.pmQr && !parts.pmQr.hidden && parts.pmQrMsg;
  const target = qrVisible
    ? parts.pmQrMsg
    : method === "paymongo" && parts.pmError
      ? parts.pmError
      : method === "card" && parts.cardError
        ? parts.cardError
        : parts.error;
  for (const node of [parts.error, parts.pmError, parts.pmQrMsg, parts.cardError]) {
    if (!node || node === target) continue;
    node.textContent = "";
    node.classList.remove("good");
    node.hidden = true;
  }
  if (!target) return;
  target.textContent = message ?? "";
  target.classList.toggle("good", Boolean(good));
  target.hidden = !message;
}

function resetPayView() {
  const entry = PLANS[planId];
  if (!entry) return;
  if (parts.pill) parts.pill.textContent = entry.label;
  if (parts.price) parts.price.textContent = peso(entry.price);
  if (parts.file) parts.file.value = "";
  if (parts.thumb) {
    parts.thumb.hidden = true;
    parts.thumb.removeAttribute("src");
  }
  if (parts.dropTitle) parts.dropTitle.textContent = "Upload your receipt";
  if (parts.email) parts.email.value = lastEmail;
  resetPmQrStage();
  setError("");
  paintSummary(entry);
  paintMethod();
}

/** Only PayPal sends a receipt now; QR Ph confirms itself. */
function receiptNote() {
  return "A screenshot from PayPal works - the payment is in Activity";
}

/** The heading and body of the "done" view, which differ by method. */
function paintDoneWords(order) {
  const thanks = q("[data-done-thanks]");
  if (!thanks) return;
  if (order?.method === "paymongo" || order?.method === "dodo") {
    thanks.textContent =
      "Payment received. Your plan is on - it switches itself on the moment " +
      "the payment is confirmed, and this page keeps checking for you.";
    return;
  }
  thanks.textContent =
    "Your receipt is in. We will check it and unlock your plan - usually within " +
    "5 minutes. This page keeps checking for you.";
}

/**
 * Which way the buyer pays. QR Ph is the one on show; PayPal is the fallback
 * for cards and buyers abroad, reached from the link under the Pay button. It
 * brings the receipt column with it, because PayPal is confirmed by a person -
 * QR Ph has no receipt to send and no email to type, PayMongo confirms it.
 */
function setMethod(next) {
  if (next === "paypal" && !paypalLink(PLANS[planId])) return;
  if (next === "paymongo" && !PLANS[planId]) return;
  if (next === "card" && (!CARD_SHOWN || !PLANS[planId])) return;
  resetPmQrStage();
  setError("");
  method = next === "paypal" || next === "card" ? next : "paymongo";
  paintMethod();
}

function paintMethod() {
  const entry = PLANS[planId];
  const ready = Boolean(paypalLink(entry));
  // A tier can never be left with no way to pay: QR Ph needs only the account
  // and a plan, which every tier has.
  if (!ready && method === "paypal") method = "paymongo";

  if (!CARD_SHOWN && method === "card") method = "paymongo";

  const onPaypal = method === "paypal";
  const onPaymongo = method === "paymongo";
  const onCard = method === "card";
  // Nothing to upload for QR Ph or a card: both confirm themselves.
  const solo = onPaymongo || onCard;

  // PayPal sits in the same grid as the wallets, whenever its link is set.
  if (parts.ppTab) {
    parts.ppTab.hidden = !ready;
    parts.ppTab.classList.toggle("on", onPaypal);
    parts.ppTab.setAttribute("aria-checked", String(onPaypal));
  }
  if (parts.cardTab) {
    parts.cardTab.hidden = !CARD_SHOWN;
    parts.cardTab.classList.toggle("on", onCard);
    parts.cardTab.setAttribute("aria-checked", String(onCard));
  }
  if (parts.cardPane) parts.cardPane.hidden = !onCard;
  if (parts.payOr) parts.payOr.hidden = !CARD_SHOWN;
  if (parts.sumSecure) {
    parts.sumSecure.textContent = onCard
      ? "Card payments by Dodo Payments, merchant of record"
      : "Payments secured by QuickPay";
  }
  void loadUsdRate();
  for (const tile of parts.channelTiles) {
    const on = onPaymongo && tile.dataset.channel === channel;
    tile.classList.toggle("on", on);
    tile.setAttribute("aria-checked", String(on));
  }
  if (parts.paypalPane) parts.paypalPane.hidden = !onPaypal;
  if (parts.paymongoPane) parts.paymongoPane.hidden = !onPaymongo;
  // The receipt column belongs to PayPal; QR Ph has nothing to send.
  if (parts.side) parts.side.hidden = solo;
  // With the receipt column gone, the remaining column takes the whole card.
  if (parts.cols) parts.cols.classList.toggle("pay-solo", solo);
  if (parts.title) parts.title.textContent = payHeading();
  if (parts.pmAmount && entry) parts.pmAmount.textContent = peso(entry.price);
  paintAccountPrice();
  if (parts.pmHint && entry && !onPaymongo) {
    parts.pmHint.textContent =
      "Scan the QR with any bank or e-wallet app. Your plan turns on by itself.";
  }
  if (parts.dropNote && !parts.file?.files?.[0]) parts.dropNote.textContent = receiptNote();
  if (parts.ppLink && entry) parts.ppLink.href = paypalLink(entry);
  if (parts.ppAmount && entry) parts.ppAmount.textContent = peso(entry.price);
  // The same door with no amount on it, for a buyer who would rather type the
  // address in the PayPal app or send again later.
  if (parts.ppAddress && PAYPAL_HANDLE) {
    parts.ppAddress.href = `https://paypal.me/${PAYPAL_HANDLE}`;
    parts.ppAddress.textContent = `paypal.me/${PAYPAL_HANDLE}`;
  }
}

/** 460000000 -> "460M tokens". */
function tokenWords(n) {
  const value = Number(n) || 0;
  if (value >= 1e9) return `${(value / 1e9).toFixed(1).replace(/\.0$/, "")}B tokens`;
  if (value >= 1e6) return `${Math.round(value / 1e6)}M tokens`;
  return `${value.toLocaleString()} tokens`;
}

/** "Oct 11" - a day in a sentence. */
function dayWords(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/**
 * A smaller plan starts right away, so before paying for one the buyer sees
 * what they keep, what they lose and when it is better to switch - with their
 * own numbers. Anything else goes straight to the payment form.
 */
async function openCheckoutOrSwitch(plan) {
  let preview = null;
  try {
    const { data } = await supabase.rpc("preview_plan_change", { p_plan: plan });
    preview = data?.ok ? data : null;
  } catch {
    preview = null;
  }
  if (!preview || preview.direction !== "downgrade") return openCheckout(plan);

  const from = preview.current_label || "your plan";
  const to = preview.new_label || PLANS[plan]?.label || "the new plan";
  const unit = preview.window === "day" ? "a day" : preview.window === "month" ? "a month" : "a week";
  const windowWord = preview.window === "day" ? "today" : preview.window === "month" ? "this month" : "this week";
  const credit = Number(preview.credit_days) || 0;
  const setText = (selector, text) => {
    const node = q(selector);
    if (node) node.textContent = text;
  };

  setText("[data-switch-lede]", `You're switching from ${from} to ${to}. It starts right away.`);
  setText(
    "[data-switch-keep]",
    credit > 0
      ? `your unused days, as ${Math.round(credit)} extra day${Math.round(credit) === 1 ? "" : "s"} of ${to}${preview.credit_capped ? " (the most a downgrade carries)" : ""} - your plan runs until ${dayWords(preview.ends_at)}.`
      : `a full ${to} allowance right away, and 30 days - your plan runs until ${dayWords(preview.ends_at)}.`
  );
  setText(
    "[data-switch-lose]",
    Number(preview.unused_tokens) > 0
      ? `your remaining ${from} usage ${windowWord}, ${tokenWords(preview.unused_tokens)}. Unused usage doesn't carry over.`
      : `nothing - you've already used ${windowWord}'s ${from} allowance.`
  );
  setText(
    "[data-switch-next]",
    `${tokenWords(preview.new_allowance)} ${unit} instead of ${tokenWords(preview.current_allowance)}.`
  );
  const ends = preview.current_ends_at ? dayWords(preview.current_ends_at) : "";
  setText(
    "[data-switch-tip]",
    Number(preview.unused_tokens) > 0
      ? `Tip: switch after you've used up ${windowWord}'s ${from} usage${ends ? `, or wait until your ${from} plan ends on ${ends}` : ""} - then you lose nothing.`
      : ""
  );
  const go = q("[data-switch-go]");
  if (go) {
    go.textContent = `Switch to ${to} now`;
    go.onclick = () => openCheckout(plan);
  }
  const keep = q("[data-switch-keep-btn]");
  if (keep) keep.textContent = `Keep ${from}`;
  showView("switch");
}

function openCheckout(plan) {
  if (!PLANS[plan]) return;
  planId = plan;
  resetPayView();
  showView("pay");
}

/**
 * The buyer coming back from PayMongo. They arrive with the order id in the
 * URL, so the page can show them that order instead of asking them to start
 * again - and it says the truth either way: if the webhook has already landed,
 * the chip reads Approved, and if it has not, the page keeps checking.
 */
async function resumeOrder(id) {
  const { data, error } = await supabase
    .from("orders")
    .select("id, plan, plan_label, amount_php, status, note, method, created_at, decided_at")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return false;
  remember(data);
  if (data.method === "paymongo" && data.status === "pending" && session?.access_token) {
    try {
      const res = await fetch(PAYMONGO_CHECKOUT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "verify", order_id: data.id }),
      });
      const answer = await res.json().catch(() => ({}));
      if (answer?.status === "approved") {
        showDone({ ...data, status: "approved" });
        return true;
      }
      if (answer?.qr_image_url) {
        if (PLANS[data.plan]) {
          planId = data.plan;
          resetPayView();
        }
        showView("pay");
        showPmQrStage({
          orderId: data.id,
          plan: data.plan,
          planLabel: answer.plan_label || data.plan_label || PLANS[data.plan]?.label || data.plan,
          amountPhp: answer.amount_php ?? data.amount_php,
          pricePhp: data.amount_php,
          qrImageUrl: answer.qr_image_url,
          deeplink: answer.deeplink,
          channel: answer.channel,
        });
        return true;
      }
    } catch {
      /* fall through to standard confirmation view */
    }
  }
  showDone(data);
  return true;
}

/**
 * Buying starts with an account: the order lands in it, the receipt upload is
 * signed-in only, and the database itself refuses guest orders. The plan rides
 * through sign-up and log-in in the URL, so the visitor comes back to this
 * exact page with the same plan chosen.
 */
function openAuthGate(plan) {
  const entry = PLANS[plan];
  const text = q("[data-gate-text]");
  if (text && entry) {
    text.textContent =
      `Payment for ${entry.label} lives in an account. Create one in under a minute - ` +
      `you will come straight back here with ${entry.label} still selected.`;
  }
  for (const link of root.querySelectorAll("[data-go]")) {
    const target = link.dataset.go;
    link.href = entry ? `${target}.html?plan=${encodeURIComponent(plan)}` : `${target}.html`;
  }
  showView("auth");
}

/**
 * The nav shows the way back to the account once there is a session. The slot
 * itself is kept - the bar is a three-column grid, so swapping the element out
 * would move what sits beside it.
 */
function paintNav() {
  const slot = nav("[data-nav-auth]");
  if (!slot || !session?.user) return;
  const link = document.createElement("a");
  link.className = "nav-login";
  link.href = "account.html";
  link.textContent = "Your account";
  // Refer & earn opens the account page's Invite tab (referral.js).
  const refer = document.createElement("a");
  refer.className = "nav-login nav-refer";
  refer.href = "account.html#invite";
  refer.textContent = "Refer & earn";
  slot.replaceChildren(refer, link);
}

// ── the receipt ────────────────────────────────────────────────────────────

function pickFile() {
  const file = parts.file.files[0];
  setError("");
  if (!file) {
    if (parts.thumb) parts.thumb.hidden = true;
    if (parts.dropTitle) parts.dropTitle.textContent = "Upload your receipt";
    if (parts.dropNote) parts.dropNote.textContent = receiptNote();
    return;
  }
  if (parts.dropTitle) parts.dropTitle.textContent = "Receipt added";
  if (parts.dropNote) parts.dropNote.textContent = "Tap to choose a different one";
  if (file.size > MAX_BYTES) {
    if (parts.thumb) parts.thumb.hidden = true;
    setError("That photo is over 8 MB - please pick a smaller one.");
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (!parts.thumb) return;
    parts.thumb.src = String(reader.result);
    parts.thumb.hidden = false;
  };
  reader.readAsDataURL(file);
}

function uploadWords(error) {
  const message = (error?.message ?? "").toLowerCase();
  if (message.includes("mime") || message.includes("invalid")) {
    return "That picture type is not supported - a JPG or PNG works.";
  }
  if (message.includes("size") || message.includes("exceeded") || message.includes("too large")) {
    return "That photo is over 8 MB - please pick a smaller one.";
  }
  if (message.includes("fetch") || message.includes("network")) {
    return "Can't reach the server - check your connection and try again.";
  }
  return "Could not send the receipt - please try again.";
}

function orderWords(error) {
  const message = (error?.message ?? "").toLowerCase();
  if (message.includes("log in") || message.includes("create an account")) {
    return "Please log in (or create an account) before ordering.";
  }
  if (message.includes("receipt upload")) {
    return "Your receipt did not arrive - please choose it again.";
  }
  if (message.includes("valid email")) {
    return "That email address does not look right.";
  }
  if (message.includes("fetch") || message.includes("network")) {
    return "Can't reach the server - check your connection and try again.";
  }
  return "Could not place the order - please try again.";
}

async function submit() {
  if (busy || !planId || !parts.file || !parts.email) return;
  // A session can end while the page is open; buying always needs a live one.
  const fresh = await supabase.auth.getSession();
  session = fresh.data?.session ?? null;
  if (!session?.user) return openAuthGate(planId);

  const email = parts.email.value.trim().toLowerCase();
  const file = parts.file.files[0];

  if (!file) return setError("Choose a photo of your receipt first.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return setError("That email address does not look right.");
  }
  if (file.size > MAX_BYTES) {
    return setError("That photo is over 8 MB - please pick a smaller one.");
  }
  const type = file.type.toLowerCase();
  const fromName = (/\.(jpe?g|png|webp|heic|heif)$/i.exec(file.name)?.[1] ?? "").toLowerCase();
  const extension = EXTENSIONS[type] ?? fromName.replace(/^jpeg$/, "jpg");
  if (!extension) return setError("A JPG, PNG or HEIC photo works best.");

  busy = true;
  if (parts.done) parts.done.disabled = true;
  setError("Sending your receipt...", true);
  try {
    const path = `${uuid()}.${extension}`;
    const upload = await supabase.storage.from("payment-proofs").upload(path, file, {
      contentType: type || "image/jpeg",
      upsert: false,
    });
    if (upload.error) return setError(uploadWords(upload.error));

    const { data, error } = await supabase.rpc("create_order", {
      p_email: email,
      p_plan: planId,
      p_proof_path: path,
      p_method: method,
    });
    if (error) return setError(orderWords(error));

    lastEmail = email;
    remember(data);
    showDone(data);
  } finally {
    busy = false;
    if (parts.done) parts.done.disabled = false;
  }
}

function showDone(order) {
  shownOrder = order;
  if (parts.orderId) parts.orderId.textContent = order.id;
  if (parts.doneAccount) {
    parts.doneAccount.hidden = !["paymongo", "dodo"].includes(order?.method) || order?.status !== "approved";
    if (order?.id) {
      parts.doneAccount.href = `account.html?paid=1&order=${encodeURIComponent(order.id)}`;
    }
  }
  paintDoneWords(order);
  paintDoneChip(order.status);
  setError("");
  showView("done");
  startPolling();
}

// ── the tracker ────────────────────────────────────────────────────────────

/** The rows worth showing: what this browser sent, plus the account's own. */
async function collectOrders() {
  const rows = new Map();

  // The tracker checks the newest few of this browser's orders; older ones
  // stay in the signed-in list once an account has them.
  for (const local of localOrders().slice(0, 6)) {
    const { data } = await supabase.rpc("order_status", { p_id: local.id, p_email: local.email });
    const row = Array.isArray(data) ? data[0] : data;
    if (row) rows.set(row.id, row);
  }

  if (session?.user) {
    const { data } = await supabase
      .from("orders")
      .select("id, plan, plan_label, amount_php, status, note, method, created_at, decided_at")
      .eq("user_id", session.user.id)
      .order("created_at", { ascending: false })
      .limit(20);
    for (const row of data ?? []) rows.set(row.id, row);
  }

  return [...rows.values()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/** How the buyer paid. Orders that predate the choice only knew GCash. */
function methodWord(name) {
  return methodWords(name);
}

function orderCard(row) {
  const card = el("div", "pay-card");
  const top = el("div", "pay-card-top");
  const chip = el("span", "pay-chip", statusWords(row.status));
  chip.classList.add(row.status);
  top.append(el("code", null, row.id), chip);
  card.append(top);
  const line = [
    row.plan_label || PLANS[row.plan]?.label || row.plan,
    peso(row.amount_php),
    methodWord(row.method),
    when(row.created_at),
  ]
    .filter(Boolean)
    .join(" · ");
  card.append(el("p", "pay-card-line", line));
  if (row.status === "rejected" && row.note) {
    card.append(el("p", "pay-card-note", `Reason: ${row.note}`));
  }
  return card;
}

function renderOrders(rows) {
  if (!parts.orders) return;
  parts.orders.replaceChildren();
  if (!rows.length) {
    parts.orders.append(
      el("p", "pay-empty", "No orders yet. Send a receipt and it will show up here."),
    );
    return;
  }
  for (const row of rows) parts.orders.append(orderCard(row));
}

async function fillTracker() {
  if (parts.trackError) parts.trackError.hidden = true;
  if (parts.orders && !parts.orders.childElementCount) {
    parts.orders.append(el("p", "pay-empty", "Loading..."));
  }
  const rows = await collectOrders();
  renderOrders(rows);
  const fresh = shownOrder ? rows.find((row) => row.id === shownOrder.id) : null;
  if (fresh) {
    shownOrder = { ...shownOrder, ...fresh };
    paintDoneChip(fresh.status);
  }
}

function paintDoneChip(status) {
  if (!parts.orderChip) return;
  parts.orderChip.className = `pay-chip ${status}`;
  parts.orderChip.textContent = statusWords(status);
}

async function findOrder() {
  if (!parts.findId || !parts.findEmail) return;
  const id = parts.findId.value.trim().toUpperCase();
  const email = parts.findEmail.value.trim();
  if (parts.trackError) parts.trackError.hidden = true;
  if (!id || !email) {
    return showTrackError("Type the order id and the email you paid with.");
  }
  const { data, error } = await supabase.rpc("order_status", { p_id: id, p_email: email });
  if (error) return showTrackError("Could not look that up - check the connection and try again.");
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return showTrackError("No order matches that id and email.");
  renderOrders([row]);
  if (parts.orders) {
    parts.orders.prepend(
      el("p", "pay-card-line", "The order you looked up. Refresh shows all of them."),
    );
  }
}

function showTrackError(message) {
  if (!parts.trackError) return;
  parts.trackError.textContent = message;
  parts.trackError.classList.remove("good");
  parts.trackError.hidden = false;
}

function copyId(button) {
  if (!parts.orderId) return;
  const id = parts.orderId.textContent;
  navigator.clipboard?.writeText(id).then(
    () => (button.textContent = "Copied"),
    () => (button.textContent = "Press Ctrl+C"),
  );
  window.setTimeout(() => (button.textContent = "Copy id"), 2400);
}

// ── keeping the status fresh ───────────────────────────────────────────────

function startPolling() {
  stopPolling();
  watching = true;
  poller = window.setInterval(() => {
    if (document.hidden) return;
    void fillTracker();
  }, POLL_MS);
}

function stopPolling() {
  if (poller) window.clearInterval(poller);
  poller = 0;
  watching = false;
}

// ── entry points ───────────────────────────────────────────────────────────

/**
 * The free month needs an account too, and the old sheet asked for it in a
 * dialog. It is a plain redirect now: a visitor with a session goes to the
 * claim, a visitor without one goes to sign up carrying the errand.
 */
async function startTrial() {
  const { data } = await supabase.auth.getSession();
  session = data?.session ?? null;
  location.href = session?.user ? "account.html?trial=1" : "register.html?trial=1";
}

async function init() {
  if (!root) return;
  collect();
  wire();
  // The dashboard's prices, before anything is drawn with them.
  adoptPrices();

  const { data } = await supabase.auth.getSession();
  session = data?.session ?? null;
  if (session?.user?.email) lastEmail = session.user.email;
  paintNav();

  supabase.auth.onAuthStateChange((_event, next) => {
    session = next ?? null;
    if (session?.user?.email) lastEmail = session.user.email;
    paintNav();
    // A referral claimed just now (auth.js) changes this buyer's price.
    window.setTimeout(() => {
      accountPriceFor = "";
      void refreshAccountPrice();
    }, 1500);
  });

  if (page) {
    const wanted = new URLSearchParams(location.search).get("plan");
    if (!PLANS[wanted] && window.HORMA_CONFIG?.ready) {
      // A tier added from the dashboard is only known once the list lands.
      await Promise.race([
        window.HORMA_CONFIG.ready,
        new Promise((resolve) => setTimeout(resolve, PLAN_LIST_WAIT_MS)),
      ]);
      adoptPrices();
    }
    if (!PLANS[wanted]) {
      // A link without a plan has nothing to show a price for.
      location.replace("index.html#pricing");
      return;
    }
    if (session?.user) {
      // Back from PayMongo? Show that order rather than the payment form.
      const back = new URLSearchParams(location.search).get("order");
      if (back && (await resumeOrder(back.toUpperCase()))) return;
      await openCheckoutOrSwitch(wanted);
    } else openAuthGate(wanted);
    return;
  }

  if (tracker) {
    if (parts.findEmail) parts.findEmail.value = lastEmail;
    showView("track");
    await fillTracker();
    startPolling();
  }
}

// A price can be changed in the dashboard while this page is open. config.js
// announces the new one; only the numbers are repainted.
document.addEventListener("horma:config", () => {
  if (adoptPrices()) repaintPrices();
});

// The free-month button still lives on the marketing pages, which load this
// script for it. Everything else is a link now.
document.addEventListener("click", (event) => {
  const trialButton = event.target.closest("[data-free-trial]");
  if (!trialButton || trialButton.disabled) return;
  event.preventDefault();
  void startTrial();
});

void init();
