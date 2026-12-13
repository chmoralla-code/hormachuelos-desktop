// Motion and touch for every page (fx.css): sections rise in as they scroll
// into view, cards catch a spotlight under the pointer, numbers count up when
// they come into view, and a line along the top shows how far down the page
// you are. Buttons and cards stay put under the pointer: no lean, no pull.
//
// It only adds to what the page already has, so nothing depends on it, and it
// does nothing at all when the visitor asks for reduced motion.
(function () {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var root = document.documentElement;
  root.classList.add("fx");
  var finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  // ── Rise in on scroll ──
  // The usual blocks of a page are marked here, so no page needs new markup.
  // Siblings get a step each, so a row of cards ripples in left to right.
  var REVEAL = [
    "main .kicker",
    "main .section-title",
    "main .hero-sub",
    ".glance-item",
    ".feature",
    ".plans .card",
    ".faq details",
    ".closer > *",
    ".about-story",
    ".about-values li",
    ".legal-block",
    ".auth-card",
    ".reel",
    ".film",
  ].join(",");

  function mark(scope) {
    var nodes = scope.querySelectorAll(REVEAL);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.hasAttribute("data-reveal")) continue;
      // The intro hands over to the hero by itself; leave that alone.
      if (node.closest(".intro, .hero")) continue;
      node.setAttribute("data-reveal", "");
      var index = 0;
      for (var sib = node.previousElementSibling; sib && index < 6; sib = sib.previousElementSibling) {
        if (sib.matches(REVEAL)) index++;
      }
      node.style.setProperty("--reveal-i", index);
      revealer.observe(node);
    }
  }

  var revealer = new IntersectionObserver(
    function (entries) {
      for (var i = 0; i < entries.length; i++) {
        if (!entries[i].isIntersecting) continue;
        entries[i].target.classList.add("is-in");
        revealer.unobserve(entries[i].target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
  );

  // ── Count up ──
  var counter = new IntersectionObserver(
    function (entries) {
      for (var i = 0; i < entries.length; i++) {
        if (!entries[i].isIntersecting) continue;
        countUp(entries[i].target);
        counter.unobserve(entries[i].target);
      }
    },
    { threshold: 0.6 },
  );

  function countUp(node) {
    var to = parseFloat(node.getAttribute("data-count"));
    if (!isFinite(to)) return;
    var started = performance.now();
    var length = 1100;
    function step(now) {
      var t = Math.min(1, Math.max(0, (now - started) / length));
      var eased = 1 - Math.pow(1 - t, 3);
      node.textContent = String(Math.round(to * eased));
      if (t < 1) requestAnimationFrame(step);
    }
    node.textContent = "0";
    requestAnimationFrame(step);
  }

  // ── Spotlight ──
  // Not a <details>: anything before its <summary> is hidden while it is shut.
  var SPOT = ".feature, .plans .card, .glance-item, .closer, .auth-card, .about-values li, .legal-block";

  function spotlight(scope) {
    var nodes = scope.querySelectorAll(SPOT);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.classList.contains("fx-spot")) continue;
      node.classList.add("fx-spot");
      var glow = document.createElement("span");
      glow.className = "fx-glow";
      glow.setAttribute("aria-hidden", "true");
      node.insertBefore(glow, node.firstChild);
    }
  }

  if (finePointer) {
    document.addEventListener(
      "pointermove",
      function (event) {
        var spot = event.target.closest && event.target.closest(".fx-spot");
        if (spot) {
          var box = spot.getBoundingClientRect();
          spot.style.setProperty("--mx", event.clientX - box.left + "px");
          spot.style.setProperty("--my", event.clientY - box.top + "px");
        }
      },
      { passive: true },
    );
  }

  // ── How far down the page ──
  var bar = document.createElement("div");
  bar.className = "fx-progress";
  bar.setAttribute("aria-hidden", "true");
  document.body.appendChild(bar);
  var queued = false;
  function paintProgress() {
    queued = false;
    var room = root.scrollHeight - window.innerHeight;
    bar.style.setProperty("--progress", room > 0 ? Math.min(1, window.scrollY / room).toFixed(4) : "0");
    // A link to a section jumps part-way down, past blocks that never crossed
    // the window: they are simply there, not waiting to rise in on the way
    // back up.
    var waiting = document.querySelectorAll("[data-reveal]:not(.is-in)");
    for (var i = 0; i < waiting.length; i++) {
      if (waiting[i].getBoundingClientRect().bottom < 0) {
        waiting[i].classList.add("is-in");
        revealer.unobserve(waiting[i]);
      }
    }
  }
  function queueProgress() {
    if (!queued) {
      queued = true;
      requestAnimationFrame(paintProgress);
    }
  }
  window.addEventListener("scroll", queueProgress, { passive: true });
  window.addEventListener("resize", queueProgress);
  paintProgress();

  function wire(scope) {
    mark(scope);
    spotlight(scope);
    var counts = scope.querySelectorAll("[data-count]");
    for (var i = 0; i < counts.length; i++) counter.observe(counts[i]);
  }
  wire(document);

  // config.js rebuilds the pricing cards from the dashboard's tiers: give the
  // new cards the same touch, shown at once since they are already in place.
  document.addEventListener("horma:config", function () {
    wire(document);
    var cards = document.querySelectorAll(".plans .card[data-reveal]");
    for (var i = 0; i < cards.length; i++) cards[i].classList.add("is-in");
  });
})();
