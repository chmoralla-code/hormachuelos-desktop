// The home page's moving parts (home.css):
//
//   - the CLI install line under the downloads: its Copy button.
//   - the showcase in the hero: the CLI ad and a recorded desktop app run
//     building a game from one message. The ad's soundtrack starts muted;
//     the speaker button turns it on. While it is
//     on screen one plays, then the other, round and round; each tab's bottom
//     edge fills as its clip plays. Picking a tab plays that clip from the
//     start, and the round button pauses or resumes.
//   - what's new: two films that play with sound when asked.
//
// Reduced motion keeps every part working, only nothing plays by itself.
(function () {
  var still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ── The CLI in one line: copy the npm command. Each Copy button (the hero
  // pill's icon, the showcase bar's word) copies the command beside it. ──
  document.querySelectorAll("[data-cli-copy]").forEach(function (copyButton) {
    var iconOnly = copyButton.getAttribute("data-cli-copy") === "icon";
    copyButton.addEventListener("click", function () {
      var text = copyButton.parentNode.querySelector("[data-cli-command]").textContent;
      var done = function (ok) {
        if (iconOnly) copyButton.setAttribute("aria-label", ok ? "Copied" : "Select it to copy");
        else copyButton.textContent = ok ? "Copied" : "Select it";
        copyButton.classList.toggle("is-done", ok);
        setTimeout(function () {
          if (iconOnly) copyButton.setAttribute("aria-label", "Copy the install command");
          else copyButton.textContent = "Copy";
          copyButton.classList.remove("is-done");
        }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      } else done(false);
    });
  });

  // ── See it work ──
  var show = document.querySelector("[data-show]");
  if (show) showcase(show);

  function showcase(show) {
    var tabs = show.querySelectorAll("[data-show-tab]");
    var panels = {};
    var all = show.querySelectorAll("[data-show-panel]");
    for (var i = 0; i < all.length; i++) panels[all[i].getAttribute("data-show-panel")] = all[i];
    var playButton = show.querySelector("[data-show-play]");
    var soundButton = show.querySelector("[data-show-sound]");
    var soundOn = false;
    var said = show.querySelector("[data-show-said]");
    var note = show.querySelector("[data-show-note]");
    // The window's top bar: the npm command for the CLI, a computer picker
    // and a download for the desktop app.
    var bars = show.querySelectorAll("[data-show-bar]");
    var current = "cli";
    // Paused by the visitor (the button) stays paused until they say so;
    // scrolling away only pauses until the showcase is back on screen.
    var heldByVisitor = still;
    var onScreen = false;

    function videoOf(kind) {
      return panels[kind].querySelector("video");
    }

    function meterOf(kind) {
      return show.querySelector('[data-show-tab="' + kind + '"] .show-meter');
    }

    function select(kind, fromStart) {
      var previous = videoOf(current);
      if (kind !== current) {
        previous.pause();
        meterOf(current).style.setProperty("--played", "0");
      }
      current = kind;
      for (var i = 0; i < tabs.length; i++) {
        var on = tabs[i].getAttribute("data-show-tab") === kind;
        tabs[i].classList.toggle("is-on", on);
        tabs[i].setAttribute("aria-selected", on ? "true" : "false");
        tabs[i].tabIndex = on ? 0 : -1;
      }
      for (var k in panels) panels[k].hidden = k !== kind;
      for (var b = 0; b < bars.length; b++) bars[b].hidden = bars[b].getAttribute("data-show-bar") !== kind;
      show.setAttribute("data-current", kind);
      // Only a clip with a soundtrack offers the sound button.
      show.classList.toggle("no-sound", !panels[kind].hasAttribute("data-sound"));
      // Each clip brings its own caption: the CLI ad, or the app's real run.
      if (said) said.textContent = panels[kind].getAttribute("data-said") || "";
      if (note) note.textContent = panels[kind].getAttribute("data-note") || "";
      var video = videoOf(kind);
      if (video.preload === "none") video.preload = "auto";
      if (fromStart) {
        try {
          video.currentTime = 0;
        } catch (err) {
          /* Not loaded yet: it starts at 0 anyway. */
        }
      }
      sync();
    }

    // The clip after (or before) this one, in the tabs' order, round.
    function other(kind, step) {
      var order = [];
      for (var i = 0; i < tabs.length; i++) order.push(tabs[i].getAttribute("data-show-tab"));
      return order[(order.indexOf(kind) + (step || 1) + order.length) % order.length];
    }

    // Play when on screen and not held; otherwise pause. The button shows
    // what a press would do.
    function sync() {
      var video = videoOf(current);
      var shouldPlay = onScreen && !heldByVisitor && !document.hidden;
      if (shouldPlay) {
        var started = video.play();
        if (started && started.catch) started.catch(function () {
          /* Autoplay refused (data saver): the button is there to start it. */
          heldByVisitor = true;
          paint();
        });
      } else video.pause();
      paint();
    }

    function paint() {
      var paused = heldByVisitor || !onScreen;
      show.classList.toggle("is-paused", paused);
      playButton.setAttribute("aria-label", paused ? "Play" : "Pause");
    }

    for (var t = 0; t < tabs.length; t++) {
      tabs[t].addEventListener("click", function () {
        heldByVisitor = false;
        select(this.getAttribute("data-show-tab"), true);
      });
      // Arrow keys move between the tabs, as a tab list should.
      tabs[t].addEventListener("keydown", function (event) {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        var next = other(this.getAttribute("data-show-tab"), event.key === "ArrowLeft" ? -1 : 1);
        heldByVisitor = false;
        select(next, true);
        show.querySelector('[data-show-tab="' + next + '"]').focus();
      });
    }

    // Sound needs the visitor's click (browsers keep autoplay muted). Asking for
    // sound also means "play": a paused clip starts.
    if (soundButton)
      soundButton.addEventListener("click", function () {
        soundOn = !soundOn;
        for (var kind in panels) videoOf(kind).muted = !soundOn;
        show.classList.toggle("is-sound", soundOn);
        soundButton.setAttribute("aria-pressed", soundOn ? "true" : "false");
        soundButton.setAttribute("aria-label", soundOn ? "Turn sound off" : "Turn sound on");
        if (soundOn && heldByVisitor) {
          heldByVisitor = false;
          sync();
        }
      });

    playButton.addEventListener("click", function () {
      heldByVisitor = !heldByVisitor;
      if (!heldByVisitor && videoOf(current).ended) select(current, true);
      else sync();
    });

    // The desktop app's bar: Windows | Mac | Linux, and one Download that
    // follows the choice - the installer for Windows, the install page for the
    // other two. It starts on the visitor's own computer (download.js).
    var systems = show.querySelectorAll("[data-os]");
    var getButton = show.querySelector("[data-os-get]");
    function pickSystem(name) {
      for (var s = 0; s < systems.length; s++) {
        var on = systems[s].getAttribute("data-os") === name;
        systems[s].classList.toggle("is-on", on);
        systems[s].setAttribute("aria-checked", on ? "true" : "false");
        if (on) getButton.setAttribute("href", systems[s].getAttribute("data-href"));
      }
      if (name === "windows") getButton.setAttribute("download", "");
      else getButton.removeAttribute("download");
    }
    if (getButton) {
      for (var s = 0; s < systems.length; s++) {
        systems[s].addEventListener("click", function () {
          pickSystem(this.getAttribute("data-os"));
        });
      }
      pickSystem(document.documentElement.getAttribute("data-system") || "windows");
    }

    for (var k in panels) {
      (function (kind) {
        var video = videoOf(kind);
        video.addEventListener("timeupdate", function () {
          if (video.duration) meterOf(kind).style.setProperty("--played", (video.currentTime / video.duration).toFixed(4));
        });
        // One finished: the next one starts from the top.
        video.addEventListener("ended", function () {
          meterOf(kind).style.setProperty("--played", "1");
          if (still) {
            heldByVisitor = true;
            paint();
            return;
          }
          select(other(kind), true);
        });
        // Clicking the picture pauses or resumes too.
        video.addEventListener("click", function () {
          playButton.click();
        });
      })(k);
    }

    new IntersectionObserver(
      function (entries) {
        onScreen = entries[0].isIntersecting;
        sync();
      },
      { threshold: 0.4 },
    ).observe(show.querySelector(".show-stage"));

    document.addEventListener("visibilitychange", sync);
    paint();
  }

  // ── What's new: two films. The play button starts one with sound and the
  // browser's own controls; starting one pauses the other. At the end it
  // goes back to its poster. ──
  var films = document.querySelectorAll("[data-film]");
  films.forEach(function (film) {
    var video = film.querySelector("video");
    film.querySelector(".film-play").addEventListener("click", function () {
      films.forEach(function (other) {
        if (other !== film) other.querySelector("video").pause();
      });
      film.classList.add("is-on");
      video.controls = true;
      video.play();
      video.focus();
    });
    video.addEventListener("ended", function () {
      film.classList.remove("is-on");
      video.controls = false;
      video.load();
    });
  });
})();
