// The Philippines map under the hero headline: Luzon, Visayas and Mindanao,
// drawn as dot-matrix islands from ph-paths.js.
//
// The city pings are decorative: we do not know where anyone is. A soft ping
// cycles through the big cities. When builders.js announces a new arrival
// ("builders:join"), a line draws itself from a city to the "joined today"
// figure; when it lands the figures roll over (detail.commit) and a "+1"
// rises. The figures themselves are builders.js's job.
(function () {
  const svg = document.querySelector("[data-ph-map]");
  const P = window.PH_PATHS;
  if (!svg || !P) return;

  const NS = "http://www.w3.org/2000/svg";
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const box = svg.closest(".ph");
  const trail = document.querySelector("[data-ph-trail]");
  const plus = document.querySelector("[data-ph-plus]");
  const target = document.querySelector("[data-builders-today]");

  // [id, label, label x, label y, anchor] in the map's own units.
  const REGIONS = [
    ["luzon", "Luzon", 210, 120, "start"],
    ["visayas", "Visayas", 186, 400, "end"],
    ["mindanao", "Mindanao", 262, 650, "middle"],
  ];
  // Big cities per region, [x, y]: Manila, Baguio, Legazpi, Puerto Princesa;
  // Cebu, Iloilo, Tacloban, Bacolod; Davao, Cagayan de Oro, Zamboanga, GenSan.
  const CITIES = {
    luzon: [[164, 264], [148, 192], [270, 322], [76, 458]],
    visayas: [[277, 436], [225, 420], [320, 398], [240, 421]],
    mindanao: [[343, 565], [306, 509], [206, 571], [327, 603]],
  };

  const el = (name, attrs, parent) => {
    const node = document.createElementNS(NS, name);
    for (const key in attrs) node.setAttribute(key, attrs[key]);
    if (parent) parent.appendChild(node);
    return node;
  };

  svg.setAttribute("viewBox", "-10 -10 " + (P.w + 20) + " " + (P.h + 20));
  const defs = el("defs", {}, svg);
  const groups = {};
  REGIONS.forEach(([id, label, lx, ly, anchor], i) => {
    // One dot pattern per region, so each can carry its own colour.
    const pattern = el("pattern", { id: "ph-dots-" + id, width: 4.4, height: 4.4, patternUnits: "userSpaceOnUse", class: "ph-" + id }, defs);
    el("circle", { cx: 2.2, cy: 2.2, r: 1.5, class: "ph-dot" }, pattern);
    el("path", { id: "ph-shape-" + id, d: P[id] }, defs);

    const g = el("g", { class: "ph-region ph-" + id, style: "--i:" + i }, svg);
    el("use", { href: "#ph-shape-" + id, class: "ph-tint" }, g);
    el("use", { href: "#ph-shape-" + id, fill: "url(#ph-dots-" + id + ")", class: "ph-dots" }, g);
    const text = el("text", { x: lx, y: ly, "text-anchor": anchor, class: "ph-name" }, g);
    text.textContent = label;
    for (const [x, y] of CITIES[id]) el("circle", { cx: x, cy: y, r: 3, class: "ph-city" }, g);
    groups[id] = g;
  });
  const pings = el("g", { class: "ph-pings" }, svg);

  const ids = Object.keys(CITIES);
  const pick = () => {
    const id = ids[Math.floor(Math.random() * ids.length)];
    const list = CITIES[id];
    return [id, list[Math.floor(Math.random() * list.length)]];
  };

  function ping(id, x, y, big) {
    const ring = el("circle", { cx: x, cy: y, r: 3, class: "ph-ping ph-" + id + (big ? " is-join" : "") }, pings);
    ring.addEventListener("animationend", () => ring.remove());
  }

  function light(id) {
    groups[id].classList.remove("is-lit");
    void groups[id].getBoundingClientRect();
    groups[id].classList.add("is-lit");
  }

  // The islands rise in the first time the map is seen; the idle pings run
  // only while it is on screen.
  let timer = null;
  new IntersectionObserver((entries) => {
    const seen = entries.some((e) => e.isIntersecting);
    if (seen) svg.classList.add("is-in");
    clearInterval(timer);
    timer = seen && !still ? setInterval(() => ping(...idlePick()), 1600) : null;
  }, { threshold: 0.2 }).observe(svg);

  function idlePick() {
    const [id, [x, y]] = pick();
    return [id, x, y, false];
  }

  // A point in the map's units, in the trail layer's (the .ph box's) pixels.
  function fromMap(x, y) {
    const m = svg.getScreenCTM();
    const r = box.getBoundingClientRect();
    return [m.a * x + m.e - r.left, m.d * y + m.f - r.top];
  }

  // The line from a city to the "joined today" figure, then the roll-over.
  document.addEventListener("builders:join", (event) => {
    if (still || !trail || !box || !target || document.hidden) return; // figures show at once
    event.preventDefault();
    const commit = event.detail.commit;
    const delta = event.detail.delta || 1;
    const [id, [cx, cy]] = pick();
    const r = box.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const [x1, y1] = fromMap(cx, cy);
    // Land just beside the figure, on the side facing the map.
    const toRight = x1 > t.right - r.left;
    const x2 = toRight ? t.right - r.left + 10 : t.left - r.left - 10;
    const y2 = t.top - r.top + t.height / 2;
    // A gentle arc, bowed upward.
    const mx = (x1 + x2) / 2;
    const my = Math.min(y1, y2) - Math.max(40, Math.abs(x2 - x1) * 0.25);

    trail.setAttribute("viewBox", "0 0 " + r.width + " " + r.height);
    const path = el("path", { d: `M${x1} ${y1}Q${mx} ${my} ${x2} ${y2}`, class: "ph-line ph-" + id }, trail);
    const comet = el("circle", { r: 4.5, class: "ph-comet ph-" + id, cx: x1, cy: y1 }, trail);
    const length = path.getTotalLength();
    path.style.strokeDasharray = length;
    path.style.strokeDashoffset = length;

    ping(id, cx, cy, true);
    light(id);

    const DRAW = 1100;
    const start = performance.now();
    function step(now) {
      const k = Math.min(1, (now - start) / DRAW);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; // ease in-out
      path.style.strokeDashoffset = length * (1 - e);
      const p = path.getPointAtLength(length * e);
      comet.setAttribute("cx", p.x);
      comet.setAttribute("cy", p.y);
      if (k < 1) return requestAnimationFrame(step);
      land();
    }
    let landed = false;
    function land() {
      if (landed) return;
      landed = true;
      commit();
      if (plus) {
        plus.textContent = "+" + delta;
        plus.classList.remove("is-on");
        void plus.offsetWidth;
        plus.classList.add("is-on");
      }
      target.classList.remove("is-hit");
      void target.offsetWidth;
      target.classList.add("is-hit");
      path.classList.add("is-done");
      comet.classList.add("is-done");
      setTimeout(() => {
        path.remove();
        comet.remove();
      }, 900);
    }
    requestAnimationFrame(step);
    setTimeout(land, DRAW + 1500); // a paused tab never strands the figures
  });
})();
