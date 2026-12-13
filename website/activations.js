// "Someone just bought": a corner card showing a real recent activation.
//
// Every word and number on it comes from public.recent_activations(), which
// returns approved orders only - the plan, what that buyer paid, and the moment
// they bought. Nothing here is invented and nothing is on a timer that pretends
// otherwise: the card carries the order's own timestamp, so an activation from
// three hours ago reads "3 hours ago". An order that is not in the table is not
// on the screen.
//
// It is a card, not a dialog: it never covers the page, never takes focus and
// never blocks a click. Closing it ends it for the visit, and it keeps quiet
// while the tab is in the background - a visitor reading another tab should not
// come back to a stack of them.
//
// Styling lives in promo.css, beside the Mac announcement's card.
(function () {
  const RPC_URL =
    "https://harkwgkotfovpsctoxuy.supabase.co/rest/v1/rpc/recent_activations";
  const PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";

  const FIRST_MS = 9000; // let the page settle before the first card
  const VISIBLE_MS = 6000; // how long one card stays up
  const GAP_MS = 5000; // wait between cards
  const MAX_CARDS = 8; // per visit, so it informs and never nags
  const FRESH_HOURS = 168; // a week; older activations are not "just bought"
  const SESSION_KEY = "horma-activations-closed";

  function sessionGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (err) {
      return "blocked";
    }
  }

  /** How long ago, in the plainest words that are still true. */
  function ago(ms) {
    const minutes = Math.floor(ms / 60000);
    if (minutes < 1) return "moments ago";
    if (minutes === 1) return "1 minute ago";
    if (minutes < 60) return minutes + " minutes ago";
    const hours = Math.floor(minutes / 60);
    if (hours === 1) return "1 hour ago";
    if (hours < 24) return hours + " hours ago";
    const days = Math.floor(hours / 24);
    return days === 1 ? "yesterday" : days + " days ago";
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  /** Shuffled, so a visitor sees a different mix than the last one did. */
  function shuffled(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  async function fetchActivations() {
    const response = await fetch(RPC_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: PUBLISHABLE_KEY,
        Authorization: "Bearer " + PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ p_limit: 25 }),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const rows = await response.json();
    if (!Array.isArray(rows)) return [];

    const cutoff = Date.now() - FRESH_HOURS * 3600 * 1000;
    return rows
      .map((row) => ({
        plan: String(row.plan_label || "").trim(),
        amount: Number(row.amount_php),
        at: Date.parse(row.activated_at),
      }))
      .filter(
        (row) =>
          row.plan && Number.isFinite(row.at) && row.at >= cutoff && row.at <= Date.now(),
      );
  }

  /** ₱2,800 - the amount as the buyer paid it. */
  function pesos(value) {
    return Number.isFinite(value)
      ? "₱" + value.toLocaleString("en-PH", { maximumFractionDigits: 0 })
      : "";
  }

  function mountCard(row, onClose) {
    const card = el("div", "act-card");
    card.setAttribute("role", "status");
    card.setAttribute("aria-live", "polite");

    const body = el("div", "act-body");
    body.append(
      el("p", "act-plan", row.plan),
      el("p", "act-when", pesos(row.amount) + " · " + ago(Date.now() - row.at)),
    );

    const close = el("button", "act-close");
    close.type = "button";
    close.setAttribute("aria-label", "Stop showing these");
    close.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
    close.addEventListener("click", onClose);

    card.append(el("span", "act-dot"), body, close);
    document.body.appendChild(card);
    requestAnimationFrame(() => card.classList.add("is-in"));
    return card;
  }

  function unmountCard(card) {
    card.classList.remove("is-in");
    setTimeout(() => card.remove(), 300);
  }

  function run(rows) {
    const queue = shuffled(rows);
    let shown = 0;
    let timer = null;
    let current = null;

    function stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (current) {
        unmountCard(current);
        current = null;
      }
    }

    function closed() {
      stop();
      try {
        sessionStorage.setItem(SESSION_KEY, "1");
      } catch (err) {
        /* a blocked store only means it may ask again next visit */
      }
    }

    function next() {
      // Background tabs stay silent: the cards wait rather than pile up.
      if (document.hidden || shown >= MAX_CARDS) {
        timer = setTimeout(next, GAP_MS);
        return;
      }
      current = mountCard(queue[shown % queue.length], closed);
      shown += 1;
      const card = current;
      timer = setTimeout(() => {
        if (current === card) {
          unmountCard(card);
          current = null;
        }
        timer = setTimeout(next, GAP_MS);
      }, VISIBLE_MS);
    }

    timer = setTimeout(next, FIRST_MS);
  }

  async function start() {
    if (sessionGet(SESSION_KEY)) return;
    // A checkout return, a receipt or an explicit opt-out is not the moment.
    const params = new URLSearchParams(location.search);
    if (params.has("nopopup") || params.has("code") || /[#&]access_token=/.test(location.hash)) return;
    // The Mac announcement and the tour are dialogs; this waits its turn and
    // gives up if one is open, rather than stacking a second layer on the page.
    if (document.querySelector(".tour-pop")) return;

    let rows = [];
    try {
      rows = await fetchActivations();
    } catch (err) {
      return; // silent, like config.js: a failed feed shows nothing at all
    }
    if (!rows.length) return;
    if (document.querySelector(".tour-pop")) return;
    run(rows);
  }

  if (document.readyState === "complete") setTimeout(start, 400);
  else window.addEventListener("load", () => setTimeout(start, 400), { once: true });
})();
