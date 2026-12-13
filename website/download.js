// One download button for Windows, Mac and Linux.
//
// The button offers the installer for the visitor's own computer: Windows by
// default, the Mac page on a Mac, the Linux page on Linux. The
// chevron beside it opens a small menu with all three, for anyone downloading
// for another machine. Notes marked data-dl-note="windows" / "mac" / "linux"
// follow the same choice.
(function () {
  var ua = navigator.userAgent || "";
  var platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
  // An iPad also says "Macintosh", but it has a touch screen and no Mac app.
  var isMac = /mac/i.test(platform) || (/Macintosh/.test(ua) && !("ontouchend" in document));
  // Android phones say "Linux" too, and ChromeOS says "CrOS": neither runs the
  // desktop app, so both keep the default.
  var isLinux = !isMac && /linux/i.test(platform + " " + ua) && !/android|CrOS/i.test(ua);
  var system = isMac ? "mac" : isLinux ? "linux" : "windows";
  // Shared with home.js, whose showcase picker starts on the same computer.
  document.documentElement.setAttribute("data-system", system);

  function closeAll(except) {
    document.querySelectorAll("[data-dl]").forEach(function (box) {
      if (box === except) return;
      var menu = box.querySelector("[data-dl-menu]");
      var more = box.querySelector("[data-dl-more]");
      if (menu) menu.hidden = true;
      if (more) more.setAttribute("aria-expanded", "false");
    });
  }

  document.querySelectorAll("[data-dl]").forEach(function (box) {
    var main = box.querySelector("[data-dl-main]");
    var label = box.querySelector("[data-dl-label]");
    var badge = main && main.querySelector(".download-version");
    if (system !== "windows" && main) {
      main.setAttribute("href", system + ".html");
      main.removeAttribute("download");
      if (label) label.textContent = isMac ? "Download for Mac" : "Download for Linux";
      // The badge shows that build's own version, read from the menu below.
      var stamp = box.querySelector(isMac ? "[data-mac-version]" : "[data-linux-version]");
      if (badge && stamp) badge.textContent = stamp.textContent;
    }
    var more = box.querySelector("[data-dl-more]");
    var menu = box.querySelector("[data-dl-menu]");
    if (!more || !menu) return;
    more.addEventListener("click", function (event) {
      event.stopPropagation();
      var open = menu.hidden;
      closeAll(box);
      menu.hidden = !open;
      more.setAttribute("aria-expanded", String(open));
    });
  });

  document.addEventListener("click", function () {
    closeAll(null);
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeAll(null);
  });

  document.querySelectorAll("[data-dl-note]").forEach(function (note) {
    note.hidden = note.getAttribute("data-dl-note") !== system;
  });
})();
