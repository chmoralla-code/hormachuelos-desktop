// "Haiku 5.5": a one-time announcement popup on the homepage.
//
// Once per browser, like the tour and the Mac news. It queues behind the
// same first-visit slot the referral card owns (`hormaModelNoticeActive`)
// and behind the tour itself, so a visit never gets two popups.
(function () {
  const SEEN_KEY = "horma-news-haiku-5-5-v1";
  const TOUR_KEY = "horma-tour-seen-v1";
  const DELAY_MS = 1400;

  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch (err) {
      return "blocked";
    }
  }

  // Read before the page finishes loading: the tour marks itself seen on load,
  // so this is what tells a first visit from a return.
  const tourSeenBefore = read(TOUR_KEY);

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
    overlay.setAttribute("aria-label", "Haiku 5.5 is now available");

    const card = el("div", "news-card");
    const badge = el("p", "news-badge", "NEW · MODEL");
    const title = el("h2", "news-title", "Haiku 5.5");
    const sub = el(
      "p",
      "news-sub",
      "Now on every plan - Anthropic's newest Claude, live in your model picker today. Pick it like any other model."
    );

    const laptop = el("div", "news-laptop");
    const lid = el("div", "news-lid");
    const screen = document.createElement("img");
    screen.className = "news-screen";
    screen.src = "media/haiku-5-5-screen.jpg";
    screen.alt = "The HORMACHUELOS model picker with Haiku 5.5 selected";
    lid.appendChild(screen);
    laptop.append(lid, el("div", "news-base"));

    const points = el("ul", "news-points");
    [
      ["Every plan", "free and trial included - no upgrade needed"],
      ["Where you'd expect", "the Anthropic group in your model picker"],
      ["Same model switcher", "one click in any chat, new or old"],
    ].forEach(([head, text]) => {
      const item = el("li");
      item.append(el("strong", null, head), el("span", null, " - " + text));
      points.appendChild(item);
    });

    const actions = el("div", "news-actions");
    const go = el("a", "buy news-go", "See plans");
    go.href = "plans.html";
    const later = el("button", "news-later", "Maybe later");
    later.type = "button";
    actions.append(go, later);

    const close = el("button", "tour-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

    card.append(badge, title, sub, laptop, points, actions, close);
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
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) shut();
    });
    go.focus();
  }

  window.hormaOpenHaikuNews = openNews;

  function maybeOpen() {
    if (isErrand()) return;
    // The referral card takes this visit; the model news can return next time.
    if (window.hormaModelNoticeActive) return;
    if (read(SEEN_KEY)) return;
    // A first visit belongs to the tour; the news waits for the next one.
    if (!tourSeenBefore) return;
    if (document.querySelector(".tour-pop")) return;
    if (!remember()) return;
    setTimeout(() => {
      if (!document.querySelector(".tour-pop")) openNews();
    }, DELAY_MS);
  }

  // After promo.js has had its turn, so a first visit is recognised as one.
  if (document.readyState === "complete") setTimeout(maybeOpen, 50);
  else window.addEventListener("load", () => setTimeout(maybeOpen, 50), { once: true });
})();
