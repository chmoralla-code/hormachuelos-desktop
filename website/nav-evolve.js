// The home page's header, two touches on top of nav-menu.js (which builds the
// links) and clean.css (which draws the floating pill):
//
//   1. At the top of the page the header is a wide, bare bar; once the hero
//      starts to scroll away it tightens into the pill. (.is-wide, evolve.css)
//   2. The link for the section on screen - Download over the hero, Pricing,
//      FAQ - gets an orange pill that slides from one link to the next.
//
// Loaded after nav-menu.js. Desktop only: a phone has the menu button instead.
(() => {
  const bar = document.querySelector("header.nav");
  const links = bar && bar.querySelector(".nav-links");
  const main = document.querySelector("main");
  if (!bar || !links || !main) return;

  // Which section each link stands for, by the link's own #target.
  const SECTIONS = { "#top": ".hero", "#pricing": "#pricing", "#faq": "#faq" };
  const pairs = [];
  for (const link of links.querySelectorAll("a")) {
    const hash = link.hash;
    const section = SECTIONS[hash] && document.querySelector(SECTIONS[hash]);
    if (section) pairs.push([link, section]);
  }

  const glider = document.createElement("span");
  glider.className = "nav-glider";
  glider.setAttribute("aria-hidden", "true");
  links.prepend(glider);

  let active = null;
  function slide(link) {
    if (link === active) return;
    if (active) active.classList.remove("is-active");
    active = link;
    if (!link || !links.offsetWidth) {
      glider.style.opacity = "0";
      return;
    }
    link.classList.add("is-active");
    glider.style.opacity = "1";
    glider.style.width = link.offsetWidth + "px";
    glider.style.transform = "translateX(" + link.offsetLeft + "px)";
  }

  // The pill's own width, for the wide bar to shrink to (a transition needs a
  // number, and "fit-content" is not one).
  function measure() {
    const wide = bar.classList.contains("is-wide");
    bar.classList.add("is-measuring");
    bar.classList.remove("is-wide");
    bar.style.setProperty("--nav-pill", Math.ceil(bar.getBoundingClientRect().width) + 1 + "px");
    // How wide the right-hand group is (theme switch, account buttons), so the
    // wide bar can give the brand the same room and keep the links dead centre.
    const after = links.nextElementSibling;
    if (after) {
      const box = bar.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(bar).paddingRight) || 0;
      bar.style.setProperty("--nav-side", Math.ceil(box.right - pad - after.getBoundingClientRect().left) + "px");
    }
    bar.classList.toggle("is-wide", wide);
    void bar.offsetWidth;
    bar.classList.remove("is-measuring");
  }

  let queued = false;
  function update() {
    queued = false;
    // Wide while the top of the page content is still at the top of the screen.
    const top = main.getBoundingClientRect().top;
    // Only the first few pixels: any further and the bare links would run over
    // the hero's badge before the pill's backing arrives.
    const wide = top > -16;
    if (wide !== bar.classList.contains("is-wide")) {
      if (!wide) measure();
      bar.classList.toggle("is-wide", wide);
    }
    // The section under a line a third of the way down the screen.
    const line = window.innerHeight * 0.35;
    let found = null;
    for (const [link, section] of pairs) {
      const box = section.getBoundingClientRect();
      if (box.top <= line && box.bottom > line) found = link;
    }
    slide(found);
  }
  function queue() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  }

  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", () => {
    measure();
    const link = active;
    active = null;
    slide(link);
    queue();
  });
  measure();
  update();
  // The theme switch and the signed-in account links arrive after this runs,
  // and web fonts change every width: measure again once things have settled.
  window.addEventListener("load", measure);
  setTimeout(measure, 1500);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
})();
