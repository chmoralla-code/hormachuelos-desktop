// The tour video: a popup the first time someone opens the site, and the
// homepage's "tour" section, where it can be played again any time.
//
// Once means once per browser: the popup marks itself seen the moment it
// opens, so a reload, a closed tab or a second page never brings it back. A
// browser that cannot remember (private mode, storage blocked) never sees it
// at all - better missing once than nagging on every visit.
//
// Browsers only autoplay video without sound, so the popup starts muted with
// a big "tap for sound" button; the section's player is an ordinary one.
(function () {
  const SEEN_KEY = "horma-tour-seen-v1";
  const SRC = "media/hormachuelos-tour.mp4";
  const POSTER = "media/hormachuelos-tour.jpg";
  const DELAY_MS = 1200;
  // The first-visit popup is hidden (2026-10-19: popup announcements are off).
  // The tour section on the page still plays. Set true to bring the popup back.
  const POPUP_ON = false;

  function remember() {
    try {
      if (localStorage.getItem(SEEN_KEY)) return false;
      localStorage.setItem(SEEN_KEY, String(Date.now()));
      return localStorage.getItem(SEEN_KEY) !== null;
    } catch (err) {
      return false;
    }
  }

  /** A sign-in link, a checkout return or an explicit opt-out is not a first visit. */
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

  function openTour() {
    const lastFocus = document.activeElement;
    const overlay = el("div", "tour-pop");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Hormachuelos in 23 seconds");

    const card = el("div", "tour-card");
    const badge = el("p", "tour-badge", "NEW · 23-SECOND TOUR");

    const stage = el("div", "tour-stage");
    const video = document.createElement("video");
    video.src = SRC;
    video.poster = POSTER;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.preload = "auto";
    stage.appendChild(video);

    const sound = el("button", "tour-sound", "🔊 Tap for sound");
    sound.type = "button";
    const bar = el("div", "tour-bar");
    const fill = el("span", "tour-bar-fill");
    bar.appendChild(fill);

    const end = el("div", "tour-end");
    end.hidden = true;
    const cta = el("a", "buy tour-cta", "Get started");
    cta.href = "#pricing";
    const again = el("button", "tour-again", "↻ Watch again");
    again.type = "button";
    end.append(cta, again);

    stage.append(sound, bar, end);

    const close = el("button", "tour-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close the video");
    close.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

    card.append(badge, stage, close);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.documentElement.classList.add("tour-open");
    requestAnimationFrame(() => overlay.classList.add("is-in"));

    const shut = () => {
      video.pause();
      overlay.classList.remove("is-in");
      document.documentElement.classList.remove("tour-open");
      document.removeEventListener("keydown", onKey);
      setTimeout(() => overlay.remove(), 260);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    };
    const onKey = (event) => {
      if (event.key === "Escape") shut();
      // Keep Tab inside the dialog.
      if (event.key === "Tab") {
        const stops = [...card.querySelectorAll("button:not([hidden]), a:not([hidden])")].filter(
          (node) => node.offsetParent !== null
        );
        if (!stops.length) return;
        const first = stops[0], last = stops[stops.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    close.addEventListener("click", shut);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) shut();
    });
    cta.addEventListener("click", shut);

    sound.addEventListener("click", () => {
      video.muted = !video.muted;
      if (!video.muted && video.ended) video.currentTime = 0;
      sound.textContent = video.muted ? "🔊 Tap for sound" : "🔇 Mute";
      sound.classList.toggle("is-on", !video.muted);
      void video.play().catch(() => {});
    });
    again.addEventListener("click", () => {
      end.hidden = true;
      sound.hidden = false;
      video.currentTime = 0;
      void video.play().catch(() => {});
    });
    // A tap on the picture itself plays or pauses.
    video.addEventListener("click", () => {
      if (video.paused) void video.play().catch(() => {});
      else video.pause();
    });
    video.addEventListener("timeupdate", () => {
      const share = video.duration ? video.currentTime / video.duration : 0;
      fill.style.transform = `scaleX(${share})`;
    });
    video.addEventListener("ended", () => {
      end.hidden = false;
      sound.hidden = true;
      cta.focus();
    });

    close.focus();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced) void video.play().catch(() => {});
  }

  window.hormaOpenTour = openTour;

  function maybePopup() {
    if (isErrand()) return;
    if (!remember()) return;
    setTimeout(openTour, DELAY_MS);
  }

  function startPopup() {
    if (!POPUP_ON) return;
    // The temporary service notice owns the first popup slot. Once it closes,
    // the ordinary first-visit tour may continue exactly as before.
    if (window.hormaModelNoticeActive) {
      window.addEventListener("horma:model-notice-closed", startPopup, { once: true });
      return;
    }
    // The home page intro (intro.js) plays first: the tour waits until the
    // visitor has scrolled through it to the page.
    const root = document.documentElement;
    if (root.classList.contains("has-intro") && !root.classList.contains("intro-done")) {
      window.addEventListener("horma:intro-done", startPopup, { once: true });
      return;
    }
    maybePopup();
  }

  if (document.readyState === "complete") startPopup();
  else window.addEventListener("load", startPopup, { once: true });
})();
