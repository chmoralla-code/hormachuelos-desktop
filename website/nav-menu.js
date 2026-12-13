// Phone menu for the top bar (styles in nav-menu.css). Adds a ☰ button that
// opens a drawer with the account links - whatever the bar shows right now,
// Log in / Sign up or Refer & earn / Account - and the site's main pages.
(() => {
  const bar = document.querySelector("header.nav");
  if (!bar || bar.classList.contains("nav-simple")) return;
  bar.classList.add("has-menu");

  const here = location.pathname.split("/").pop() || "index.html";
  const home = here === "index.html" || here === "" ? "" : "index.html";
  const LINKS = [
    ["Get started", [
      ["Pricing", `${home}#pricing`],
      ["Plans & usage", "plans.html"],
      ["Models", "about.html#models"],
      ["Download for Windows", "downloads/HORMACHUELOS-Setup.exe"],
      ["Mac", "mac.html"],
      ["Linux", "linux.html"],
      ["Android phone remote", "downloads/android/HORMACHUELOS-Remote.apk"],
    ]],
    ["Help", [
      ["FAQ", `${home}#faq`],
      ["Track your order", "track.html"],
      ["Support", "about.html#contact"],
      ["About", "about.html"],
    ]],
    ["Legal", [
      ["Terms", "terms.html"],
      ["Privacy", "privacy.html"],
    ]],
  ];

  // Desktop: page links between the brand and the account button. Usage
  // is reached from Pricing and About from the footer; both stay in the drawer.
  const PAGE_LINKS = [
    ["Pricing", `${home}#pricing`],
    ["Models", "about.html#models"],
    ["Download", `${home}#top`],
    ["FAQ", `${home}#faq`],
    ["About", "about.html"],
  ];
  const links = document.createElement("nav");
  links.className = "nav-links";
  links.setAttribute("aria-label", "Main");
  for (const [label, href] of PAGE_LINKS) {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = label;
    if (href === here) link.setAttribute("aria-current", "page");
    links.appendChild(link);
  }
  const left = bar.querySelector(".nav-left");
  if (left) left.after(links);
  else bar.prepend(links);
  // A paper backing once the page scrolls, so the bar reads over the sketches.
  const onScroll = () => bar.classList.toggle("is-scrolled", window.scrollY > 8);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  const button = document.createElement("button");
  button.type = "button";
  button.className = "nav-menu-btn";
  button.setAttribute("aria-label", "Open menu");
  button.setAttribute("aria-expanded", "false");
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  bar.appendChild(button);

  const drawer = document.createElement("div");
  drawer.className = "nav-drawer";
  drawer.hidden = true;
  document.body.appendChild(drawer);

  function build() {
    const panel = document.createElement("nav");
    panel.className = "nav-drawer-panel";
    panel.setAttribute("aria-label", "Menu");
    const top = document.createElement("div");
    top.className = "nav-drawer-top";
    top.innerHTML = '<b class="brand-name">Hormachuelos</b><button type="button" class="nav-drawer-close" aria-label="Close menu">✕</button>';
    panel.appendChild(top);

    // The account links exactly as the bar shows them now (a signed-in page
    // has already swapped them for Refer & earn / Account).
    const auth = bar.querySelector(".nav-auth");
    const account = document.createElement("div");
    account.className = "nav-drawer-account";
    for (const link of auth ? auth.querySelectorAll("a") : []) {
      const copy = document.createElement("a");
      copy.href = link.getAttribute("href");
      copy.textContent = link.textContent.trim();
      account.appendChild(copy);
    }
    if (account.children.length) panel.appendChild(account);

    for (const [title, links] of LINKS) {
      const group = document.createElement("p");
      group.className = "nav-drawer-group";
      group.textContent = title.toUpperCase();
      const list = document.createElement("div");
      list.className = "nav-drawer-links";
      for (const [label, href] of links) {
        const a = document.createElement("a");
        a.href = href;
        a.textContent = label;
        if (href === here) a.setAttribute("aria-current", "page");
        list.appendChild(a);
      }
      panel.append(group, list);
    }
    drawer.replaceChildren(panel);
  }

  function open() {
    build();
    drawer.hidden = false;
    document.documentElement.classList.add("nav-drawer-open");
    button.setAttribute("aria-expanded", "true");
    drawer.querySelector(".nav-drawer-close").focus();
  }
  function close() {
    drawer.hidden = true;
    document.documentElement.classList.remove("nav-drawer-open");
    button.setAttribute("aria-expanded", "false");
  }

  button.addEventListener("click", open);
  drawer.addEventListener("click", (event) => {
    // The scrim, the ✕, or any link closes it (a same-page #anchor included).
    if (event.target === drawer || event.target.closest(".nav-drawer-close") || event.target.closest("a")) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !drawer.hidden) close();
  });
  window.matchMedia("(min-width: 721px)").addEventListener("change", (event) => {
    if (event.matches) close();
  });
})();
