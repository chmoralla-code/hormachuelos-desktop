// "5,987 users - 58 joined today": the small line under the hero buttons.
//
// Both figures come from public.builder_stats() on the server
// (supabase/migrations/20261122180000_builders_shared_count.sql), anchored at
// 5,987 users and 58 joined today, with deterministic daily arrivals on
// Asia/Manila boundaries plus one for every real auth.users account created
// since the anchor. Because nothing is invented or stored in localStorage per
// browser, Android, PC, and fresh incognito sessions all display the exact same
// live count.
//
// The seed pair lives in the markup as well, so the line paints before this
// file runs and stays right if the request never lands.
(function () {
  const SEED_TOTAL = 5987;
  const SEED_TODAY = 58;

  // The door the line reads (the same publishable key config.js uses; it is a
  // public RPC, so nothing here is a secret).
  const STATS_URL = "https://harkwgkotfovpsctoxuy.supabase.co/rest/v1/rpc/builder_stats";
  const PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";
  const REFRESH_MS = 5 * 60 * 1000;
  const MIN_POLL_MS = 5000;
  const NEXT_ARRIVAL_BUFFER_MS = 1500;

  // Clear legacy per-browser drip keys so old localStorage state stays gone.
  try {
    localStorage.removeItem("horma-builders");
    localStorage.removeItem("horma-builders-v2");
    localStorage.removeItem("horma-builders-v3");
  } catch (_) {
    /* Ignore blocked storage (e.g. strict private browsing). */
  }

  const totalNode = document.querySelector("[data-builders-total]");
  const todayNode = document.querySelector("[data-builders-today]");
  if (!totalNode || !todayNode) return;

  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const leaf = document.querySelector(".builders-leaf");
  const format = (value) => Number(value).toLocaleString("en-US");

  // On arrival both figures count up from nothing to where they stand now, the
  // way the "at a glance" figures do. A figure that changes mid-count (the
  // server answering, someone joining) just moves the finish line.
  // The count waits until the line is on screen: behind the intro cover it
  // would finish before anyone saw it.
  const COUNT_MS = 1600;
  const counting = new Map();
  const lastValues = new Map();

  function countUp(node, value) {
    counting.set(node, value);
    node.style.minWidth = node.getBoundingClientRect().width + "px";
    node.style.textAlign = "right";
    node.textContent = "0";
    const line = node.closest("[data-builders]") || node;
    const seen = new IntersectionObserver(function (entries) {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      // Hold the figure's final width so the line does not grow as digits
      // arrive. Measured again now, once the line is on screen and its font
      // has loaded (the first measure, on arrival, may be the fallback font).
      node.style.minWidth = "";
      node.textContent = format(counting.get(node));
      node.style.minWidth = node.getBoundingClientRect().width + "px";
      node.style.textAlign = "right";
      node.textContent = "0";
      const started = performance.now();
      function step(now) {
        // A frame's timestamp can fall just before `started`; never below 0.
        const t = Math.min(1, Math.max(0, (now - started) / COUNT_MS));
        const eased = 1 - Math.pow(1 - t, 3);
        node.textContent = format(Math.round(counting.get(node) * eased));
        if (t < 1) return requestAnimationFrame(step);
        counting.delete(node);
        node.style.minWidth = "";
        node.style.textAlign = "";
      }
      requestAnimationFrame(step);
    }, { threshold: 0.6 });
    seen.observe(line);
  }

  // ── Rolling digits, for figures marked data-odometer ──
  // Each digit is a column holding 0-9 that slides to its digit, like a car's
  // odometer. On arrival the figure rolls up from zeros (once on screen);
  // after that only the digits that changed roll. Screen readers get the
  // plain figure from a hidden span.
  function buildOdometer(node, text) {
    node.textContent = "";
    const said = document.createElement("span");
    said.className = "odo-sr";
    said.textContent = text;
    const box = document.createElement("span");
    box.className = "odo";
    box.setAttribute("aria-hidden", "true");
    for (const ch of text) {
      if (!/\d/.test(ch)) {
        const sep = document.createElement("span");
        sep.className = "odo-sep";
        sep.textContent = ch;
        box.appendChild(sep);
        continue;
      }
      const col = document.createElement("span");
      col.className = "odo-col";
      const strip = document.createElement("span");
      strip.className = "odo-strip";
      for (let d = 0; d <= 9; d++) {
        const digit = document.createElement("span");
        digit.textContent = String(d);
        strip.appendChild(digit);
      }
      strip.style.transform = "translateY(" + -Number(ch) * 10 + "%)";
      col.appendChild(strip);
      box.appendChild(col);
    }
    node.append(said, box);
    node._odo = text;
  }

  function rollOdometer(node, text) {
    const shape = (t) => t.replace(/\d/g, "0");
    // A new shape (999 -> 1,000) needs new columns: they start at zero.
    if (!node._odo || shape(node._odo) !== shape(text)) {
      buildOdometer(node, shape(text));
      void node.offsetWidth;
    }
    node.querySelector(".odo-sr").textContent = text;
    const digits = text.replace(/\D/g, "");
    const strips = node.querySelectorAll(".odo-strip");
    strips.forEach(function (strip, i) {
      // The right-most digit moves first, the way a counter ticks over.
      strip.style.transitionDelay = (still ? 0 : (strips.length - 1 - i) * 60) + "ms";
      strip.style.transform = "translateY(" + -Number(digits[i]) * 10 + "%)";
    });
    node._odo = text;
  }

  function paintOdometer(node, value, prev) {
    const text = format(value);
    node.dataset.value = text;
    if (!node.dataset.painted) {
      node.dataset.painted = "1";
      buildOdometer(node, text.replace(/\d/g, "0"));
      if (still) return rollOdometer(node, text);
      // The first roll waits until the figure is on screen.
      node.dataset.waiting = "1";
      node.classList.add("is-first");
      const line = node.closest("[data-builders]") || node;
      const seen = new IntersectionObserver(function (entries) {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        seen.disconnect();
        delete node.dataset.waiting;
        rollOdometer(node, node.dataset.value);
        setTimeout(() => node.classList.remove("is-first"), 2400);
      }, { threshold: 0.4 });
      seen.observe(line);
      return;
    }
    if (node.dataset.waiting) return; // the first roll picks up dataset.value
    rollOdometer(node, text);
    if (!still && node === todayNode && leaf && typeof prev === "number" && value > prev) {
      leaf.classList.remove("is-new");
      void leaf.offsetWidth;
      leaf.classList.add("is-new");
    }
  }

  function paint(node, value) {
    const prev = lastValues.get(node);
    lastValues.set(node, value);
    if (node.hasAttribute("data-odometer")) return paintOdometer(node, value, prev);
    if (counting.has(node)) {
      counting.set(node, value);
      return;
    }
    const text = format(value);
    if (node.textContent === text && node.dataset.painted) return;
    const first = !node.dataset.painted;
    node.dataset.painted = "1";
    if (first) {
      if (still) node.textContent = text;
      else countUp(node, value);
      return;
    }
    node.textContent = text;
    if (still) return;
    node.classList.remove("is-bump");
    void node.offsetWidth;
    node.classList.add("is-bump");
    // Someone joined (ignore midnight resets downward): the leaf gives a little flutter.
    if (node === todayNode && leaf && typeof prev === "number" && value > prev) {
      leaf.classList.remove("is-new");
      void leaf.offsetWidth;
      leaf.classList.add("is-new");
    }
  }

  /** Paint the fallback seed before the first server response lands. */
  paint(totalNode, SEED_TOTAL);
  paint(todayNode, SEED_TODAY);

  /** The server's own figures, or null when the request does not land. */
  async function fetchStats() {
    try {
      const res = await fetch(STATS_URL, {
        method: "POST",
        cache: "no-store",
        headers: {
          apikey: PUBLISHABLE_KEY,
          Authorization: "Bearer " + PUBLISHABLE_KEY,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      // A database without the function yet answers 404; the seed pair already
      // painted, so that is not an error worth showing anyone.
      if (!res.ok) return null;
      const value = await res.json();
      const total = Number(value && value.total);
      const today = Number(value && value.today);
      if (!Number.isFinite(total) || total < 0) return null;
      if (!Number.isFinite(today) || today < 0) return null;
      const serverNow = value && value.server_now ? Date.parse(value.server_now) : NaN;
      const nextAt = value && value.next_at ? Date.parse(value.next_at) : NaN;
      return {
        total: Math.round(total),
        today: Math.round(today),
        serverNow,
        nextAt,
      };
    } catch (_) {
      return null;
    }
  }

  function show(stats) {
    paint(totalNode, stats.total);
    paint(todayNode, stats.today);
  }

  // Someone joined. A listener (ph-map.js draws a line from the map to the
  // count) may call preventDefault() to hold the figures, then call
  // detail.commit() when its animation lands. Without one they show at once.
  function announce(stats) {
    const prev = lastValues.get(todayNode);
    const settled = todayNode.dataset.painted && !todayNode.dataset.waiting;
    if (!settled || typeof prev !== "number" || stats.today <= prev) return show(stats);
    let done = false;
    const commit = function () {
      if (done) return;
      done = true;
      show(stats);
    };
    const event = new CustomEvent("builders:join", {
      cancelable: true,
      detail: { delta: stats.today - prev, commit: commit },
    });
    if (document.dispatchEvent(event)) commit();
  }

  let timer = null;
  let inFlight = false;

  function schedule(stats) {
    clearTimeout(timer);
    timer = null;
    if (document.hidden) return;
    let wait = REFRESH_MS;
    if (stats && Number.isFinite(stats.serverNow) && Number.isFinite(stats.nextAt)) {
      wait = Math.max(
        MIN_POLL_MS,
        Math.min(REFRESH_MS, stats.nextAt - stats.serverNow + NEXT_ARRIVAL_BUFFER_MS),
      );
    }
    timer = setTimeout(function () {
      void refresh();
    }, wait);
  }

  /** Ask the server for the current shared count and schedule the next check. */
  async function refresh() {
    if (inFlight) return;
    inFlight = true;
    let next = null;
    try {
      next = await fetchStats();
      if (next) announce(next);
    } finally {
      inFlight = false;
      schedule(next);
    }
  }

  // Nothing polls in a hidden tab; ask the server again as soon as it returns.
  document.addEventListener("visibilitychange", function () {
    clearTimeout(timer);
    timer = null;
    if (document.hidden) return;
    void refresh();
  });

  void refresh();
})();
