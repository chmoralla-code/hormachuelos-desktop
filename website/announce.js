// "Now on Mac": a one-time announcement popup on the homepage.
//
// Once per browser, like the tour. It never shares a visit with the tour: a
// first-time visitor gets the tour, and this waits for their next visit. The
// button speaks to the visitor's own computer - Download on a Mac, "See the
// Mac beta" everywhere else.
(function () {
  const SEEN_KEY = "horma-news-mac-beta-v1";
  const TOUR_KEY = "horma-tour-seen-v1";
  const DELAY_MS = 1400;

  const ua = navigator.userAgent || "";
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
  const isMac = /mac/i.test(platform) || (/Macintosh/.test(ua) && !("ontouchend" in document));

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
    overlay.setAttribute("aria-label", "HORMACHUELOS is now on Mac");

    const card = el("div", "news-card");
    const badge = el("p", "news-badge", "NEW · BETA");
    const title = el("h2", "news-title", "Now on Mac");
    const sub = el("p", "news-sub", "Build websites, apps & games from one chat - now on your MacBook and iMac too.");

    const laptop = el("div", "news-laptop");
    const lid = el("div", "news-lid");
    const screen = document.createElement("img");
    screen.className = "news-screen";
    screen.src = "media/mac-beta-screen.jpg";
    screen.alt = "A milk tea shop website HORMACHUELOS built from one chat";
    lid.appendChild(screen);
    laptop.append(lid, el("div", "news-base"));

    const points = el("ul", "news-points");
    [
      ["Same account & plans", "your Windows plan works on your Mac too"],
      ["Every Mac", "Apple Silicon & Intel · macOS 11+"],
      ["Your Mac's own Terminal", "with your Homebrew and tools"],
      ["Coming soon", "computer use on the whole Mac"],
    ].forEach(([head, text]) => {
      const item = el("li");
      item.append(el("strong", null, head), el("span", null, " - " + text));
      points.appendChild(item);
    });

    const actions = el("div", "news-actions");
    const go = el("a", "buy news-go", isMac ? "Download for Mac" : "See the Mac beta");
    go.href = "mac.html";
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

  window.hormaOpenMacNews = openNews;

  function maybeOpen() {
    if (isErrand()) return;
    // The service notice takes this visit; the Mac news can return next time.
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
