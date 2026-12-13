// The home page intro, for visitors who are not signed in: the sketched-leaf H,
// the name, Log in / Sign up, and "Scroll to explore". Scrolling plays a
// transition scrubbed by the page's own scroll, so scrolling back undoes it:
//
//   0-30%    the H rises, the name blurs away, the buttons fade
//   3-53%    every leaf breaks off and scatters across the window at its own
//            depth, leaving a blurred orange ghost of the H behind
//   30-52%   "Welcome to HORMACHUELOS - Make anything. Just ask." comes up
//   72-100%  the paper fades into the sky, the header returns, and the page
//            itself scrolls up from below
//
// Signed-in visitors never see it: the page opens as it always has. The
// markup is in index.html, so the cover is on screen before any script runs.
import { CoverArt } from "./intro-art.js?v=6";

(function () {
  // The page itself decides, in <head>, before the first paint: signed-in
  // visitors and links to a section never get the class, and intro.css keeps
  // the section hidden for them.
  var root = document.documentElement;
  var intro = document.querySelector(".intro");
  if (!intro || !root.classList.contains("has-intro")) return;

  var clamp01 = function (v) { return Math.max(0, Math.min(1, v)); };
  var ease = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  var span = function (p, from, to) { return clamp01((p - from) / (to - from)); };

  var stage = intro.querySelector(".intro-stage");
  var stack = intro.querySelector(".intro-stack");
  var mark = intro.querySelector(".intro-mark");
  var names = intro.querySelectorAll(".intro-name");
  var actions = intro.querySelector(".intro-actions");
  var welcome = intro.querySelector(".intro-welcome");
  var hint = intro.querySelector(".intro-hint");

  var still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Fewer leaves on a phone: the same H, half the drawing.
  // The canvas rides inside the stage, so the H is placed relative to it - it
  // stays right as the stage scrolls away at the end.
  // Painting the leaves takes a moment, so it waits until the cover's words
  // and buttons are on screen; the leaves then fade in.
  var art = null;
  var running = false;
  function buildArt() {
    art = new CoverArt(function () {
      var box = mark.getBoundingClientRect();
      var top = stage.getBoundingClientRect().top;
      return new DOMRect(box.left, box.top - top, box.width, box.height);
    }, still, window.innerWidth < 700 ? 300 : 520);
    stage.insertBefore(art.canvas, stage.firstChild);
    layout();
    requestAnimationFrame(function () { art.canvas.classList.add("is-drawn"); });
  }
  requestAnimationFrame(function () { setTimeout(buildArt, 0); });

  // "Scroll to explore" plays the rest by scrolling to the page.
  hint.addEventListener("click", function (event) {
    event.preventDefault();
    window.scrollTo({ top: intro.offsetTop + intro.offsetHeight - window.innerHeight, behavior: still ? "auto" : "smooth" });
  });

  // The scroll sets where the transition should be; what is drawn eases
  // toward it. A fast flick of the wheel or a swipe jumps the scroll from
  // start to end in a frame or two - drawn straight, the leaves would teleport
  // from the H to their scattered places. Easing, with a speed limit, glides
  // through the whole flight (at least FASTEST_SECONDS from end to end) however
  // fast the scroll, while a slow scroll still tracks the finger closely. This runs with reduced motion too: it adds no motion
  // of its own, only keeps the scroll's motion from skipping frames (Windows
  // with animation effects off reports reduced motion).
  var EASE_SECONDS = 0.14;
  /** The whole transition never plays in less than this, however fast the scroll. */
  var FASTEST_SECONDS = 1.2;
  var p = 0;
  var target = 0;
  var lastTime = 0;
  var frame = 0;

  function scrollTarget() {
    var rect = intro.getBoundingClientRect();
    var travel = Math.max(1, intro.offsetHeight - window.innerHeight);
    return clamp01(-rect.top / travel);
  }

  function step(now) {
    var dt = lastTime ? Math.min(0.1, (now - lastTime) / 1000) : 1 / 60;
    lastTime = now;
    var gap = target - p;
    var move = gap * (1 - Math.exp(-dt / EASE_SECONDS));
    var limit = dt / FASTEST_SECONDS;
    move = Math.max(-limit, Math.min(limit, move));
    p = Math.abs(gap) < 0.0005 ? target : p + move;
    layout();
    frame = p === target ? 0 : requestAnimationFrame(step);
    if (!frame) lastTime = 0;
  }

  function follow() {
    target = scrollTarget();
    if (!frame) frame = requestAnimationFrame(step);
  }

  function layout() {
    var rect = intro.getBoundingClientRect();

    // Drawing stops once the intro has scrolled away, and starts again on
    // the way back.
    var inView = rect.bottom > 0;
    if (art) {
      if (inView && !running) { art.start(); running = true; }
      if (!inView && running) { art.stop(); running = false; }
      art.setProgress(p);
    }

    var lift = ease(span(p, 0, 0.55));
    stack.style.transform = "translateY(" + (-lift * 14).toFixed(3) + "vh) scale(" + (1 - lift * 0.08).toFixed(4) + ")";

    var gone = span(p, 0, 0.3);
    for (var i = 0; i < names.length; i++) {
      names[i].style.opacity = String((i ? 0.22 : 1) * (1 - gone));
      names[i].style.filter = gone > 0.001 ? "blur(" + (gone * 7).toFixed(2) + "px)" : "";
    }
    var actionsGone = span(p, 0, 0.14);
    actions.style.opacity = String(1 - actionsGone);
    actions.style.visibility = actionsGone >= 1 ? "hidden" : "visible";
    hint.style.opacity = String(1 - span(p, 0, 0.1));
    hint.style.visibility = p >= 0.1 ? "hidden" : "visible";

    var shown = ease(span(p, 0.3, 0.52));
    var rise = ease(span(p, 0.62, 1));
    welcome.style.opacity = String(shown * (1 - span(p, 0.88, 1)));
    welcome.style.transform = "translate(-50%, calc(-50% + " + ((1 - shown) * 26).toFixed(2) + "px - " + (rise * 17).toFixed(3) + "vh))";
    welcome.style.filter = shown < 1 ? "blur(" + ((1 - shown) * 6).toFixed(2) + "px)" : "";

    // The paper and the leaves give way to the sky, and the header returns.
    var handOff = ease(span(p, 0.72, 1));
    stage.style.setProperty("--paper", String(1 - handOff));
    if (art) art.canvas.style.opacity = String(1 - handOff * 0.85);
    var done = p > 0.86;
    if (done && !document.documentElement.classList.contains("intro-done")) {
      document.documentElement.classList.add("intro-done");
      // The first-visit tour (promo.js) waits for this.
      window.dispatchEvent(new Event("horma:intro-done"));
    } else if (!done) {
      document.documentElement.classList.remove("intro-done");
    }
  }

  window.addEventListener("scroll", follow, { passive: true });
  window.addEventListener("resize", follow);
  // A reload part-way down starts where the page is, not from the top.
  p = target = scrollTarget();
  layout();
})();
