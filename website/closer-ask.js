// The closing banner's two live touches.
//
//   1. A chat box that types example requests by itself, one after another:
//      what "just ask" looks like. It only types while the banner is on
//      screen, and shows one request, still, for reduced motion.
//   2. The hero's live figures (builders.js), repeated above the buttons.
//      They are copied from the hero's own nodes, so the two always agree.
(() => {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ── 1. The typing chat box ──
  const box = document.querySelector("[data-closer-ask]");
  const text = box && box.querySelector("[data-closer-ask-text]");
  if (text) {
    // Things the app really makes: games, sites, Roblox, motion video.
    const ASKS = [
      "create me simple snake game",
      "build a landing page for my café",
      "make a Roblox obby with checkpoints",
      "make a 15-second motion video for my brand",
      "turn this sketch into a working app",
    ];
    let ask = 0;
    let shown = ASKS[0].length;
    let erasing = false;
    let timer = null;
    let running = false;

    function step() {
      const full = ASKS[ask];
      let wait;
      if (!erasing && shown < full.length) {
        shown++;
        wait = 38 + Math.random() * 50; // uneven, like a person typing
      } else if (!erasing) {
        erasing = true;
        box.classList.add("is-sent");
        wait = 1700; // the finished request rests a moment
      } else if (shown > 0) {
        box.classList.remove("is-sent");
        shown = Math.max(0, shown - 3);
        wait = 22;
      } else {
        erasing = false;
        ask = (ask + 1) % ASKS.length;
        wait = 350;
      }
      text.textContent = ASKS[ask].slice(0, shown);
      timer = setTimeout(step, wait);
    }

    if (!still && "IntersectionObserver" in window) {
      new IntersectionObserver((entries) => {
        const seen = entries[entries.length - 1].isIntersecting && !document.hidden;
        if (seen === running) return;
        running = seen;
        clearTimeout(timer);
        if (seen) timer = setTimeout(step, 900);
      }, { threshold: 0.4 }).observe(box);
    }
  }

  // ── 2. The live figures ──
  const pairs = [
    ["[data-builders-total]", "[data-closer-total]"],
    ["[data-builders-today]", "[data-closer-today]"],
  ];
  for (const [from, to] of pairs) {
    const source = document.querySelector(from);
    const target = document.querySelector(to);
    if (!source || !target) continue;
    // builders.js keeps the current figure in data-value on its odometers.
    const copy = () => {
      if (source.dataset.value) target.textContent = source.dataset.value;
    };
    new MutationObserver(copy).observe(source, { attributes: true, attributeFilter: ["data-value"] });
    copy();
  }
})();
