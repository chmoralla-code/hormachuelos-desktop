// The Everyday offer's countdown: a slim bar above the nav until the end that
// config.js states (window.HORMA_OFFER, the one source of the date), plus the
// Pro card's ring. The first page view of a browser session gets the one
// moment of motion - the bar drops in, light crosses it, the digits warm twice,
// and the Pro card's ring pulses when it scrolls into view. After that the
// page is still. A closed bar stays closed in that browser; the Pro card's
// flag stays. At the end the bar goes and the cards repaint without the offer.
(function () {
  const offer = window.HORMA_OFFER;
  if (!offer || !(Date.now() < offer.end)) return;

  const CLOSED_KEY = "horma-offer-closed-20261219";
  const HELLO_KEY = "horma-offer-hello-20261219";

  function read(area, key) {
    try {
      return window[area].getItem(key);
    } catch (err) {
      return null;
    }
  }

  function write(area, key, value) {
    try {
      window[area].setItem(key, value);
    } catch (err) {
      /* private mode: the offer just shows again */
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  const hello = !read("sessionStorage", HELLO_KEY);
  write("sessionStorage", HELLO_KEY, "1");

  const pricing = document.getElementById("pricing") ? "#pricing" : "index.html#pricing";
  const units = {};
  let bar = null;

  function buildBar() {
    bar = el("section", "offer-bar" + (hello ? " is-hello" : ""));
    bar.setAttribute("aria-label", "Offer");

    const say = el("p", "offer-say");
    say.style.margin = "0";
    say.appendChild(el("i", "offer-dot"));
    // "Unlimited" is the word the bar sells, so it alone wears the accent.
    const long = el("span", "offer-long");
    long.append("Everyday models are ", el("em", "offer-hot", "unlimited"), " on Plus, Pro & Max in the app & CLI");
    const short = el("span", "offer-short");
    short.append(el("em", "offer-hot", "Unlimited"), " Everyday");
    say.append(long, short);
    say.appendChild(el("span", "offer-sr", "In the app and CLI; API keys count as usual. Offer ends 19 December 2026 at 11:59 PM Philippine time, or earlier if capacity runs out."));

    const clock = el("div", "offer-clock");
    clock.setAttribute("aria-hidden", "true");
    clock.appendChild(el("span", "offer-ends", "Ends in"));
    const list = el("span", "offer-units");
    for (const [key, label] of [["d", "d"], ["h", "h"], ["m", "m"], ["s", "s"]]) {
      const unit = el("span", "offer-unit");
      units[key] = el("b");
      unit.append(units[key], el("small", null, label));
      list.appendChild(unit);
    }
    clock.appendChild(list);
    clock.appendChild(el("span", "offer-early", "May end early if capacity runs out"));

    const act = el("div", "offer-act");
    const go = el("a", "offer-go", "See plans");
    go.href = pricing;
    const close = el("button", "offer-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Close the offer bar");
    close.addEventListener("click", () => {
      write("localStorage", CLOSED_KEY, String(Date.now()));
      removeBar();
    });
    act.append(go, close);

    // On a phone the whole bar is the link (offer.css shows this cover there).
    const cover = el("a", "offer-cover");
    cover.href = pricing;
    cover.setAttribute("aria-label", "See the plans");

    // The message and its clock sit together in the middle; the button and the
    // close stay at the right edge.
    const mid = el("div", "offer-mid");
    mid.append(say, clock);
    bar.append(mid, act, cover);
    document.body.prepend(bar);
    document.documentElement.classList.add("has-offer");
  }

  function removeBar() {
    bar?.remove();
    bar = null;
    document.documentElement.classList.remove("has-offer");
  }

  const pad = (n) => String(n).padStart(2, "0");

  function tick() {
    const left = offer.end - Date.now();
    if (left <= 0) {
      clearInterval(timer);
      removeBar(); // config.js repaints the cards at the same moment
      return;
    }
    if (!bar) return;
    const s = Math.floor(left / 1000);
    units.d.textContent = String(Math.floor(s / 86400));
    units.h.textContent = pad(Math.floor((s % 86400) / 3600));
    units.m.textContent = pad(Math.floor((s % 3600) / 60));
    units.s.textContent = pad(s % 60);
  }

  // The Pro card is painted later (config.js, once the prices land): ring it
  // once when it first comes into view, on the session's first page only.
  function greetPro() {
    if (!hello || !("IntersectionObserver" in window)) return;
    const seen = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-hello");
        seen.disconnect();
      }
    }, { threshold: 0.5 });
    const watch = () => {
      const card = document.querySelector(".pc.is-offer");
      if (!card) return false;
      seen.observe(card);
      return true;
    };
    if (watch()) return;
    const wait = new MutationObserver(() => {
      if (watch()) wait.disconnect();
    });
    wait.observe(document.body, { childList: true, subtree: true });
  }

  if (!read("localStorage", CLOSED_KEY)) buildBar();
  const timer = setInterval(tick, 1000);
  tick();
  greetPro();
})();
