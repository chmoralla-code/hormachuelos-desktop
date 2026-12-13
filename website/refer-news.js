// "Refer & earn": the referral program's one-time announcement popup.
//
// It took over the homepage's first popup slot from the old service notice.
// Shown once per browser. A visitor who arrived through a friend's invite link
// (auth.js keeps it as "horma-ref") hears the friend's side - 10% off their
// first plan - instead of being asked to invite anyone.
//
// It owns the visit the same way the old notice did: while it is due,
// `window.hormaModelNoticeActive` is set, so the tour (promo.js) waits for the
// "horma:model-notice-closed" event and the Mac news (announce.js) waits for
// a later visit. The names are kept so those two keep taking turns with it.
//
// The numbers mirror referral_rules() in the database: 10% for the friend,
// 20% credit for the referrer, PHP 1,000 a month at most, valid 90 days.
(function () {
  const SEEN_KEY = "horma-refer-news-v1";
  // The sign-up page shows it only to a visitor who came through an invite:
  // someone signing up is not the one to ask for invites yet.
  const ONLY_INVITED = document.currentScript?.hasAttribute("data-only-invited") === true;
  const REF_KEY = "horma-ref";
  const DELAY_MS = 900;

  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function remember() {
    try {
      localStorage.setItem(SEEN_KEY, String(Date.now()));
      return localStorage.getItem(SEEN_KEY) !== null;
    } catch (err) {
      return false;
    }
  }

  /** A sign-in link, a checkout return or an explicit opt-out is not the moment. */
  function isErrand() {
    if (/[#&](access_token|error)=/.test(location.hash)) return true;
    const params = new URLSearchParams(location.search);
    return params.has("code") || params.has("plan") || params.has("nopopup");
  }

  /** Whether this visitor came through someone's invite link. */
  function invited() {
    if (new URLSearchParams(location.search).has("ref")) return true;
    try {
      return Boolean(JSON.parse(read(REF_KEY) || "null")?.code);
    } catch (err) {
      return false;
    }
  }

  // The service notice (pause-news.js) runs first and owns this visit when it
  // is due; the referral card then waits for the next one.
  const pauseFirst = Boolean(window.hormaPauseNoticeActive);
  const due = !pauseFirst && !isErrand() && !read(SEEN_KEY) && (!ONLY_INVITED || invited());
  window.hormaModelNoticeActive = due || pauseFirst;
  if (!due) return;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function open() {
    if (document.querySelector(".refer-news-pop")) return;
    if (!remember()) {
      // Storage refused: showing it would mean showing it on every visit.
      release();
      return;
    }
    const friend = invited();
    const lastFocus = document.activeElement;

    const overlay = el("div", "refer-news-pop");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", friend ? "You were invited" : "Refer and earn");

    const card = el("div", "refer-news-card");
    const badge = el("p", "refer-news-badge", friend ? "YOU'RE INVITED" : "NEW · REFER & EARN");
    const gift = el("div", "refer-news-gift");
    gift.setAttribute("aria-hidden", "true");
    gift.innerHTML =
      '<svg viewBox="0 0 64 64"><rect x="10" y="26" width="44" height="30" rx="4"/><rect x="6" y="18" width="52" height="10" rx="3"/>' +
      '<path d="M32 18v38"/><path d="M32 18c-4-10-16-12-16-4 0 4 8 4 16 4zM32 18c4-10 16-12 16-4 0 4-8 4-16 4z"/></svg>';

    let title, sub, points, goText, goHref;
    if (friend) {
      title = "A friend gave you 10% off";
      sub = "You came through a friend's invite link, so your first HORMACHUELOS plan is 10% off. The discount is applied at checkout.";
      points = [
        ["10% off", "your first plan, on QR Ph"],
        ["Sign up on this device", "so the discount sticks to your new account"],
        ["Then invite your own friends", "and earn credit too"],
      ];
      // On the sign-up page they are already where the discount starts.
      goText = ONLY_INVITED ? "Continue signing up" : "See plans";
      goHref = ONLY_INVITED ? "#" : "plans.html";
    } else {
      title = "Invite friends, earn credit";
      sub = "Share your invite link. Your friend gets 10% off their first plan, and you get 20% of what they pay as credit toward your next plan.";
      points = [
        ["Your friend saves 10%", "on their first plan"],
        ["You earn 20% credit", "used automatically at your next checkout"],
        ["Up to ₱1,000 credit a month", "each credit lasts 90 days"],
        ["Your link is ready", "in Account → Invite"],
      ];
      goText = "Get my invite link";
      goHref = "account.html#invite";
    }

    const list = el("ul", "refer-news-points");
    points.forEach(([head, text]) => {
      const item = el("li");
      item.append(el("strong", null, head), el("span", null, " - " + text));
      list.appendChild(item);
    });
    const fine = el(
      "p",
      "refer-news-fine",
      friend
        ? "One discount per new account, on the first QR Ph plan."
        : "Credit is for HORMACHUELOS plans and can't be exchanged for cash. One reward per friend."
    );

    const actions = el("div", "refer-news-actions");
    const go = el("a", "refer-news-go", goText);
    go.href = goHref;
    const later = el("button", "refer-news-later", "Maybe later");
    later.type = "button";
    actions.append(later, go);

    const close = el("button", "refer-news-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

    card.append(gift, badge, el("h2", "refer-news-title", title), el("p", "refer-news-sub", sub), list, fine, actions, close);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.documentElement.classList.add("refer-news-open");
    requestAnimationFrame(() => overlay.classList.add("is-in"));

    const shut = () => {
      overlay.classList.remove("is-in");
      document.documentElement.classList.remove("refer-news-open");
      document.removeEventListener("keydown", onKey, true);
      setTimeout(() => overlay.remove(), 260);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
      release();
    };
    const onKey = (event) => {
      if (event.key === "Escape") shut();
      if (event.key !== "Tab") return;
      const stops = [later, go, close];
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", shut);
    later.addEventListener("click", shut);
    go.addEventListener("click", (event) => {
      if (go.getAttribute("href") === "#") {
        event.preventDefault();
        shut();
        return;
      }
      release();
    });
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) shut();
    });
    go.focus();
  }

  /** Hand the page back to the tour and the other news. */
  function release() {
    if (!window.hormaModelNoticeActive) return;
    window.hormaModelNoticeActive = false;
    window.dispatchEvent(new Event("horma:model-notice-closed"));
  }

  if (document.readyState === "complete") setTimeout(open, DELAY_MS);
  else window.addEventListener("load", () => setTimeout(open, DELAY_MS), { once: true });
})();
