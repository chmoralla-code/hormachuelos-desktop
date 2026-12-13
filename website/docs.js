// About as the site's one docs page (<body class="docs">, styles in docs.css).
// Builds the sidebar of every section on the page, in groups, with the section
// on screen marked and its own headings listed under it; a filter box (Ctrl K);
// and the section's name in the top bar. It also fills each [data-from] block
// from the page that owns that text (Plans, the FAQ, Terms, Privacy, the Mac
// and Linux steps), so none of it is written twice. On narrow screens the
// sidebar sits at the top of the page as a contents card.
(() => {
  if (!document.body.classList.contains("docs")) return;
  const bar = document.querySelector("header.nav");
  const main = document.querySelector("main");

  const icon = (paths) => `<svg class="docs-icon" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const ICONS = {
    start: '<path d="M5 5.5A1.5 1.5 0 0 1 6.5 4H19v13H6.5A1.5 1.5 0 0 0 5 18.5z"/><path d="M5 18.5A1.5 1.5 0 0 0 6.5 20H19v-3"/>',
    install: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
    help: '<path d="M4.5 5.5h15v10h-9l-4 3.5v-3.5h-2z"/>',
    legal: '<path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
    chevron: '<path d="m7 9.5 5 5 5-5"/>',
  };

  // [group, icon, [[label, section id, the headings listed under it]]]
  const GROUPS = [
    ["Get started", "start", [
      ["About", "about", "#about > .kicker, #computer-use > .kicker"],
      ["Plans & usage", "plans-usage", "#plans-usage .pl-h2"],
      ["Pricing", "pricing"],
      ["Models", "models"],
      ["FAQ", "faq"],
    ]],
    ["Install", "install", [
      // Windows opens the Install section, so its heading counts as Windows.
      ["Windows", "install"],
      ["Mac", "install-mac"],
      ["Linux", "install-linux"],
    ]],
    ["Help", "help", [
      ["Support", "contact"],
      ["Track your order", "track"],
      ["Status", "status"],
      ["Changelog", "changelog", "#changelog .legal-block h2"],
    ]],
    ["Legal", "legal", [
      ["Terms", "terms", "#terms .legal-block h2"],
      ["Privacy", "privacy", "#privacy .legal-block h2"],
    ]],
  ];

  const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const label = (el) => {
    const text = el.textContent.replace(/\s+/g, " ").trim().replace(/^\d+\.\s*/, "");
    // Kickers are typed in capitals; the list reads in sentence case.
    return text === text.toUpperCase() ? text[0] + text.slice(1).toLowerCase() : text;
  };
  const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  // ── The sidebar ──
  const items = [];
  const groups = GROUPS.map(([title, iconName, entries], g) => {
    const lis = entries.map(([text, id, headings]) => {
      items.push({ text, id, headings, iconName });
      return `<li data-item="${id}"><a href="#${id}">${text}</a></li>`;
    });
    return `<div class="docs-group">
      <button type="button" class="docs-group-head" aria-expanded="true" aria-controls="docs-group-${g}">
        ${icon(ICONS[iconName])}<span>${title}</span>${icon(ICONS.chevron)}
      </button>
      <ul class="docs-list" id="docs-group-${g}">${lis.join("")}</ul>
    </div>`;
  });

  const side = document.createElement("aside");
  side.className = "docs-side";
  side.innerHTML = `
    <div class="docs-top">
      <a class="brand" href="index.html"><span class="brand-name">Hormachuelos</span></a>
    </div>
    <label class="docs-search">
      ${icon(ICONS.search)}
      <input type="search" placeholder="Search the docs…" aria-label="Search the docs" autocomplete="off" />
      <kbd>Ctrl K</kbd>
    </label>
    <nav class="docs-nav" aria-label="On this page">${groups.join("")}
      <p class="docs-empty" hidden>Nothing matches. <a href="#contact">Ask Support</a>.</p>
    </nav>`;
  main.prepend(side);

  // The top bar names the section on screen.
  const title = document.createElement("span");
  title.className = "docs-here";
  const left = bar && bar.querySelector(".nav-left");
  if (left) left.append(title);
  const showTitle = (item) => {
    title.innerHTML = `${icon(ICONS[item.iconName])}<span>${item.text}</span>`;
  };
  showTitle(items[0]);

  // ── Groups fold and unfold ──
  for (const head of side.querySelectorAll(".docs-group-head")) {
    head.addEventListener("click", () => {
      const open = head.getAttribute("aria-expanded") !== "true";
      head.setAttribute("aria-expanded", String(open));
      document.getElementById(head.getAttribute("aria-controls")).hidden = !open;
    });
  }

  // ── Each item's headings, listed under it while it is on screen ──
  function listHeadings() {
    for (const item of items) {
      item.target = document.getElementById(item.id);
      item.li = side.querySelector(`[data-item="${item.id}"]`);
      item.subs = [...document.querySelectorAll(item.headings || "none")].map((el) => {
        const parent = el.parentElement;
        // A heading that opens an anchored section links to that section.
        const target = !el.id && parent.id && parent.firstElementChild === el ? parent : el;
        if (!target.id) {
          const id = slug(label(el));
          target.id = document.getElementById(id) ? `${id}-section` : id;
        }
        const text = label(el).toLowerCase() === item.text.toLowerCase() ? "Overview" : label(el);
        return { text, target };
      });
      item.li.querySelector(".docs-toc")?.remove();
      if (item.subs.length) {
        item.li.insertAdjacentHTML("beforeend", `<ul class="docs-toc" hidden>${
          item.subs.map((s) => `<li><a href="#${s.target.id}">${escape(s.text)}</a></li>`).join("")
        }</ul>`);
      }
    }
  }

  // ── The section on screen ──
  let frame = 0;
  let active = null;
  function mark() {
    frame = 0;
    const line = 140;
    let now = items[0];
    for (const item of items) if (item.target && item.target.getBoundingClientRect().top < line) now = item;
    if (now !== active) {
      for (const item of items) {
        const on = item === now;
        if (on) item.li.firstElementChild.setAttribute("aria-current", "true");
        else item.li.firstElementChild.removeAttribute("aria-current");
        const toc = item.li.querySelector(".docs-toc");
        if (toc && !search.value) toc.hidden = !on;
      }
      showTitle(now);
      active = now;
    }
    let sub = 0;
    now.subs.forEach((s, i) => {
      if (s.target.getBoundingClientRect().top < line) sub = i;
    });
    const subLinks = now.li.querySelectorAll(".docs-toc a");
    subLinks.forEach((a, i) => a.classList.toggle("is-here", i === sub));
    if (wide.matches) keepInView(subLinks[sub] || now.li.firstElementChild);
  }

  // The sidebar scrolls itself so the marked entry stays in sight.
  const wide = window.matchMedia("(min-width: 1024px)");
  const nav = side.querySelector(".docs-nav");
  function keepInView(el) {
    const box = nav.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    if (at.top < box.top + 8) nav.scrollTop -= box.top + 8 - at.top;
    else if (at.bottom > box.bottom - 8) nav.scrollTop += at.bottom - (box.bottom - 8);
  }
  window.addEventListener("scroll", () => {
    if (!frame) frame = requestAnimationFrame(mark);
  }, { passive: true });

  // ── Search: filters the list as you type; Enter opens the first match ──
  const search = side.querySelector("input");
  search.addEventListener("input", () => {
    const query = search.value.trim().toLowerCase();
    for (const link of side.querySelectorAll(".docs-nav li > a")) {
      link.parentElement.hidden = Boolean(query) && !link.textContent.toLowerCase().includes(query);
    }
    for (const item of items) {
      const toc = item.li.querySelector(".docs-toc");
      if (!toc) continue;
      // While searching every matching heading shows; a page stays for its headings.
      toc.hidden = query ? !toc.querySelector("li:not([hidden])") : item !== active;
      if (query && !toc.hidden) item.li.hidden = false;
    }
    for (const group of side.querySelectorAll(".docs-group")) {
      const list = group.querySelector(".docs-list");
      list.hidden = !query && group.querySelector(".docs-group-head").getAttribute("aria-expanded") !== "true";
      group.hidden = !list.querySelector(":scope > li:not([hidden])");
    }
    side.querySelector(".docs-empty").hidden = Boolean(side.querySelector(".docs-group:not([hidden])"));
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      const first = [...side.querySelectorAll(".docs-nav li > a")].find((link) => !link.closest("[hidden]"));
      if (first) first.click();
    } else if (event.key === "Escape") {
      search.value = "";
      search.dispatchEvent(new Event("input"));
      search.blur();
    }
  });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      search.focus();
      search.select();
    }
  });

  // ── The text that lives on other pages ──
  const pages = {};
  const load = (url) => (pages[url] ||= fetch(url)
    .then((response) => (response.ok ? response.text() : Promise.reject(new Error(url))))
    .then((html) => new DOMParser().parseFromString(html, "text/html")));
  const fills = [...document.querySelectorAll("[data-from]")].map((box) =>
    load(box.dataset.from).then((doc) => {
      const nodes = [...doc.querySelectorAll(box.dataset.pick)];
      if (nodes.length) box.replaceChildren(...nodes.map((node) => document.importNode(node, true)));
    }),
  );

  listHeadings();
  mark();
  Promise.allSettled(fills).then(() => {
    listHeadings();
    active = null;
    mark();
    // The plan cards repaint from the live list, as on the plans page.
    if (document.querySelector("[data-plan-cards]") && !document.querySelector('script[src^="plans.js"]')) {
      const script = document.createElement("script");
      script.src = "plans.js?v=11";
      document.body.append(script);
    }
    // A link to a section further down lands on it now that the text above is in.
    const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) target.scrollIntoView();
  });
})();
