// "Daily and 5-hour limits +50%": a one-time announcement on the homepage and
// the plans page.
//
// Once per browser. It queues right behind the model-pause notice: when that
// one is due this visit (`hormaPauseNoticeActive`), this waits for the next.
// Otherwise it claims the same first slot, so the referral card, the tour and
// the model news wait for a later visit and a visit never gets two popups.
(function () {
  const SEEN_KEY = "horma-news-limits-plus-half-v1";
  const DELAY_MS = 900;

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

  function openNews() {
    const lastFocus = document.activeElement;
    const overlay = el("div", "tour-pop news-pop");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Daily and 5-hour limits are now 50% higher");

    const card = el("div", "news-card");
    const badge = el("p", "news-badge", "GOOD NEWS · USAGE");
    const title = el("h2", "news-title", "More room every day");
    const sub = el(
      "p",
      "news-sub",
      "Starting today, the daily limit and the 5-hour limit on every plan are 50% higher - so you can get more done in a single day or a single session."
    );

    const points = el("ul", "news-points");
    [
      ["Daily limit +50%", "more to use each day, from the same monthly allowance"],
      ["5-hour limit +50%", "longer focused sessions before a pause"],
      ["Already live", "on every plan and every account - no update or setup needed"],
    ].forEach(([head, text]) => {
      const item = el("li");
      item.append(el("strong", null, head), el("span", null, " - " + text));
      points.appendChild(item);
    });

    const actions = el("div", "news-actions");
    const go = el("a", "buy news-go", "See the new limits");
    go.href = "plans.html#windows";
    const later = el("button", "news-later", "Got it");
    later.type = "button";
    actions.append(go, later);

    const close = el("button", "tour-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

    card.append(badge, title, sub, points, actions, close);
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
        const stops = [go, later, close];
        const first = stops[0], last = stops[stops.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    close.addEventListener("click", shut);
    later.addEventListener("click", shut);
    go.addEventListener("click", release);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) shut();
    });
    go.focus();
  }

  window.hormaOpenLimitsNews = openNews;

  // Decided now, while the page loads: after pause-news.js has claimed (or not)
  // the first slot, before the referral card, the tour and the model news look.
  const due = !window.hormaPauseNoticeActive && !isErrand() && !read(SEEN_KEY);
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
    setTimeout(openNews, DELAY_MS);
  }

  if (document.readyState === "complete") setTimeout(show, 0);
  else window.addEventListener("load", () => setTimeout(show, 0), { once: true });
})();
