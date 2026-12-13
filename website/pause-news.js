// "Four models are paused": a one-time service notice on the homepage and the
// plans page.
//
// Once per browser. It goes first: it claims the shared popup slot
// (`hormaModelNoticeActive`) before the referral card, the tour and the model
// news look at it, so a visit never gets two popups - the others wait for the
// next visit. Unlike the news cards it also shows on a first visit, because a
// buyer should know before paying.
(function () {
  const SEEN_KEY = "horma-news-model-pause-v1";
  const DELAY_MS = 900;
  const PAUSED = ["FABLE 5", "GPT-6 Astra", "Claude Opus 5.5", "GPT-6 Sol"];

  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch (err) {
      return "blocked";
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

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function openNotice() {
    const lastFocus = document.activeElement;
    const overlay = el("div", "tour-pop news-pop");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Service update: four models are temporarily paused");

    const card = el("div", "news-card");
    const badge = el("p", "news-badge", "SERVICE UPDATE");
    const title = el("h2", "news-title", "Four models are paused for now");
    const sub = el(
      "p",
      "news-sub",
      "To keep HORMACHUELOS fast and reliable for everyone, we have temporarily paused " +
        PAUSED.slice(0, -1).join(", ") +
        " and " +
        PAUSED[PAUSED.length - 1] +
        " on every plan, for new and existing accounts, while we expand capacity."
    );

    const points = el("ul", "news-points");
    [
      ["Your plan is unchanged", "your usage, chats and projects stay exactly as they are"],
      ["Everything else is live", "every other model in your picker works as usual"],
      ["They will be back", "we will re-enable them as soon as capacity allows"],
    ].forEach(([head, text]) => {
      const item = el("li");
      item.append(el("strong", null, head), el("span", null, " - " + text));
      points.appendChild(item);
    });

    const thanks = el("p", "news-sub", "Thank you for your patience and for building with us.");

    const actions = el("div", "news-actions");
    const ok = el("button", "buy news-go", "Got it");
    ok.type = "button";
    actions.append(ok);

    const close = el("button", "tour-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

    card.append(badge, title, sub, points, thanks, actions, close);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.documentElement.classList.add("tour-open");
    requestAnimationFrame(() => overlay.classList.add("is-in"));

    const shut = () => {
      overlay.classList.remove("is-in");
      document.documentElement.classList.remove("tour-open");
      document.removeEventListener("keydown", onKey);
      setTimeout(() => overlay.remove(), 260);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
      release();
    };
    const onKey = (event) => {
      if (event.key === "Escape") shut();
      if (event.key === "Tab") {
        const stops = [ok, close];
        const first = stops[0], last = stops[stops.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    close.addEventListener("click", shut);
    ok.addEventListener("click", shut);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) shut();
    });
    ok.focus();
  }

  window.hormaOpenPauseNews = openNotice;

  // Decided now, while the page loads, so the shared slot is claimed before
  // the referral card, the tour and the model news check it.
  const due = !isErrand() && !read(SEEN_KEY);
  if (due) {
    window.hormaPauseNoticeActive = true;
    window.hormaModelNoticeActive = true;
  }

  /** Hand the page back to the tour and the other news. */
  function release() {
    window.hormaPauseNoticeActive = false;
    if (!window.hormaModelNoticeActive) return;
    window.hormaModelNoticeActive = false;
    window.dispatchEvent(new Event("horma:model-notice-closed"));
  }

  function show() {
    if (!due) return;
    if (!remember()) {
      release();
      return;
    }
    setTimeout(openNotice, DELAY_MS);
  }

  if (document.readyState === "complete") setTimeout(show, 0);
  else window.addEventListener("load", () => setTimeout(show, 0), { once: true });
})();
