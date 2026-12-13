// Night mode for every page.
//
// Loaded in <head> without defer, so the theme is on <html> before the first
// paint and a dark page never flashes white. The site opens in light mode
// until the visitor presses the sun/moon button in the header; from then on
// their own choice is remembered in this browser.
(function () {
  var KEY = "horma-theme";
  var root = document.documentElement;

  function saved() {
    try {
      var value = localStorage.getItem(KEY);
      return value === "dark" || value === "light" ? value : null;
    } catch (err) {
      return null;
    }
  }

  function current() {
    return saved() || "light";
  }

  function apply(theme) {
    root.setAttribute("data-theme", theme);
    var button = document.querySelector("[data-theme-toggle]");
    if (button) {
      var dark = theme === "dark";
      button.setAttribute("aria-pressed", dark ? "true" : "false");
      button.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
      button.title = dark ? "Light mode" : "Dark mode";
    }
  }

  apply(current());

  function addButton() {
    var nav = document.querySelector(".nav");
    if (!nav || nav.querySelector("[data-theme-toggle]")) return;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "theme-toggle";
    button.setAttribute("data-theme-toggle", "");
    // Both icons ship; CSS shows the moon in light mode and the sun in dark.
    button.innerHTML =
      '<svg class="theme-icon-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" /></svg>' +
      '<svg class="theme-icon-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" /></svg>';
    button.addEventListener("click", function () {
      var next = current() === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(KEY, next);
      } catch (err) {
        /* Storage blocked: the switch still works for this page. */
      }
      apply(next);
    });
    // It sits just before the account buttons (or "Back to site" on the
    // log-in pages), and before the phone menu button.
    var before = nav.querySelector(".nav-auth, .nav-back, .nav-menu-btn");
    if (before) before.parentNode.insertBefore(button, before);
    else nav.appendChild(button);
    apply(current());
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addButton);
  else addButton();
})();
