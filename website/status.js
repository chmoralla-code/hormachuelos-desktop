// hormachuelos.com/status. Draws public_status() (20261029120000_status_page.sql):
// { checked_at, services: [{ key, name, about, now, days: [{ day, uptime }] }],
//   incidents: [{ title, services, started_at, resolved_at, updates: [{ at, step, text }] }] }
// and asks again every minute. Every word is set as text; nothing from the
// database is read as markup.
(() => {
  const RPC_URL = "https://harkwgkotfovpsctoxuy.supabase.co/rest/v1/rpc/public_status";
  const PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";
  const DAY_MS = 86_400_000;
  const MIN_MS = 60_000;
  /** Checks run every minute; this long without one means they stopped. */
  const STALE_MS = 5 * MIN_MS;

  const STATE_WORDS = { ok: "Working", degraded: "Some problems", down: "Not working", none: "Not checked yet" };
  // A red day mostly still worked, so it reads "down for a while", not "not working".
  const DAY_WORDS = { ok: "worked all day", degraded: "some problems", down: "down for a while" };
  const STEP_WORDS = {
    investigating: "Looking into it",
    identified: "Found the cause",
    monitoring: "Fixed, watching closely",
    resolved: "Fixed",
  };
  const ICONS = {
    ok: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    degraded: '<svg viewBox="0 0 24 24"><path d="M12 6v7"/><path d="M12 17.6v.2"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    none: '<svg viewBox="0 0 24 24"><path d="M7 12h10"/></svg>',
  };

  const $ = (sel) => document.querySelector(sel);
  const escapeHtml = (text) =>
    String(text).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

  /** A day's color from the share of checks that passed. */
  function dayState(uptime) {
    if (uptime == null) return "none";
    if (uptime >= 99.5) return "ok";
    if (uptime >= 95) return "degraded";
    return "down";
  }

  /** 99.987 shows as 99.98%, never rounded up to a 100% it didn't earn. */
  const percent = (value) => `${Math.floor(value * 100 + 1e-6) / 100}%`;

  const dayLabel = (iso) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const dateTime = (iso) =>
    new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  function ago(iso) {
    const minutes = Math.round((Date.now() - new Date(iso)) / MIN_MS);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
    return `on ${dateTime(iso)}`;
  }

  function lasted(fromIso, toIso) {
    const minutes = Math.max(1, Math.round((new Date(toIso) - new Date(fromIso)) / MIN_MS));
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const hourText = hours ? `${hours} hour${hours === 1 ? "" : "s"}` : "";
    const minuteText = rest ? `${rest} minute${rest === 1 ? "" : "s"}` : "";
    return [hourText, minuteText].filter(Boolean).join(" ");
  }

  const namesOf = (data, keys) =>
    keys.map((key) => data.services.find((service) => service.key === key)?.name ?? key).join(", ");

  // ── The answer ───────────────────────────────────────────────────────────

  function setHero(state, title, sub, meta) {
    $("[data-hero]").dataset.state = state;
    $("[data-hero-icon]").innerHTML = ICONS[state === "unknown" ? "none" : state];
    $("[data-hero-title]").textContent = title;
    $("[data-hero-sub]").textContent = sub;
    $("[data-hero-meta]").textContent = meta;
  }

  function renderHero(data) {
    const stale = !data.checked_at || Date.now() - new Date(data.checked_at) > STALE_MS;
    if (stale) {
      setHero(
        "unknown",
        "We can't say right now",
        "Our automatic checks haven't run for a few minutes, so this page may be out of date. The bars below show the last results we have.",
        data.checked_at ? `Last checked ${ago(data.checked_at)}.` : "",
      );
      return;
    }
    const troubled = data.services.filter((service) => service.now === "degraded" || service.now === "down");
    const isDown = troubled.some((service) => service.now === "down");
    const names = troubled.map((service) => service.name).join(", ");
    const meta = `Last checked ${ago(data.checked_at)}. This page updates by itself every minute.`;
    if (!troubled.length) {
      setHero("ok", "Everything is working", `All ${data.services.length} parts of Hormachuelos are running normally.`, meta);
    } else if (isDown) {
      setHero("down", "Something is not working", `Not working right now: ${names}. We're on it — see the update below.`, meta);
    } else {
      setHero("degraded", "Some things are slow right now", `Having problems: ${names}. Everything else works. We're on it — see the update below.`, meta);
    }
  }

  // ── Happening now ────────────────────────────────────────────────────────

  function renderNow(data) {
    const box = $("[data-now]");
    const open = data.incidents.filter((incident) => !incident.resolved_at);
    box.hidden = !open.length;
    if (!open.length) return;
    const isDown = data.services.some((service) => service.now === "down");
    box.dataset.state = isDown ? "down" : "degraded";
    box.innerHTML = open
      .map((incident) => {
        const latest = incident.updates.at(-1);
        return `
          <p class="st-now-label">Happening now</p>
          <h2 class="st-title">${escapeHtml(incident.title)}</h2>
          <p class="inc-meta">Started ${ago(incident.started_at)} · Affects: ${escapeHtml(namesOf(data, incident.services))}</p>
          <ol class="inc-steps">${steps(incident.updates)}</ol>
          ${latest ? `<p class="st-sub">Latest: <strong>${escapeHtml(STEP_WORDS[latest.step] ?? latest.step)}</strong>. We'll post here as soon as we know more.</p>` : ""}`;
      })
      .join("");
  }

  // ── Services ─────────────────────────────────────────────────────────────

  let range = matchMedia("(max-width: 600px)").matches ? 30 : 90;

  function incidentOn(data, serviceKey, iso) {
    const dayStart = new Date(`${iso}T00:00:00`).getTime();
    return data.incidents.find(
      (incident) =>
        incident.services.includes(serviceKey) &&
        new Date(incident.started_at).getTime() < dayStart + DAY_MS &&
        (incident.resolved_at ? new Date(incident.resolved_at).getTime() : Date.now()) >= dayStart,
    );
  }

  function dayText(data, service, day) {
    const state = dayState(day.uptime);
    if (state === "none") return `<strong>${dayLabel(day.day)}</strong>: we weren't checking yet.`;
    const incident = incidentOn(data, service.key, day.day);
    const what = state === "ok" ? DAY_WORDS.ok : `${DAY_WORDS[state]} (worked ${percent(day.uptime)} of the day)`;
    return `<strong>${dayLabel(day.day)}</strong>: ${what}.${incident ? ` What happened: ${escapeHtml(incident.title)}.` : ""}`;
  }

  function summaryText(days) {
    if (!days.some((day) => day.uptime != null)) return "We started checking recently. Bars fill in one day at a time.";
    const span = days.every((day) => day.uptime != null) ? `in the last ${range} days` : "since we started checking";
    const bad = days.filter((day) => ["degraded", "down"].includes(dayState(day.uptime))).length;
    if (!bad) return `No problems ${span}.`;
    return `${bad} day${bad === 1 ? "" : "s"} with problems ${span}. ${matchMedia("(hover: hover)").matches ? "Point at" : "Tap"} a yellow or red bar to see what happened.`;
  }

  function renderServices(data) {
    document.querySelectorAll("[data-range]").forEach((button) => {
      button.setAttribute("aria-pressed", String(Number(button.dataset.range) === range));
    });
    $("[data-services]").innerHTML = data.services
      .map((service) => {
        const days = service.days.slice(-range);
        const checked = days.filter((day) => day.uptime != null);
        const average = checked.length ? checked.reduce((sum, day) => sum + Number(day.uptime), 0) / checked.length : null;
        const now = STATE_WORDS[service.now] ? service.now : "none";
        const bars = days
          .map((day, index) => `<span class="bar" data-state="${dayState(day.uptime)}" data-index="${index}"></span>`)
          .join("");
        return `
          <li class="svc" data-key="${escapeHtml(service.key)}">
            <div class="svc-head">
              <div>
                <h3 class="svc-name">${escapeHtml(service.name)}</h3>
                <p class="svc-about">${escapeHtml(service.about)}</p>
              </div>
              <span class="pill" data-state="${now}">${ICONS[now]}${STATE_WORDS[now]}</span>
            </div>
            <div class="bars" aria-hidden="true">${bars}</div>
            <div class="bars-axis">
              <span>${range} days ago</span>
              <span>${average == null ? "Not checked yet" : `Worked <strong>${percent(average)}</strong> of the time`}</span>
              <span>Today</span>
            </div>
            <p class="svc-detail" aria-live="polite">${summaryText(days)}</p>
          </li>`;
      })
      .join("");
    // The minute's refresh keeps the day a reader picked.
    const pickedBar = picked && document.querySelector(`.svc[data-key="${picked.key}"] .bar[data-index="${picked.index}"]`);
    if (pickedBar) showDay(data, pickedBar);
  }

  let picked = null;

  function showDay(data, bar) {
    const row = bar.closest(".svc");
    const service = data.services.find((item) => item.key === row.dataset.key);
    const day = service.days.slice(-range)[Number(bar.dataset.index)];
    picked = { key: row.dataset.key, index: bar.dataset.index };
    row.querySelectorAll(".bar[aria-current]").forEach((other) => other.removeAttribute("aria-current"));
    bar.setAttribute("aria-current", "true");
    row.querySelector(".svc-detail").innerHTML = dayText(data, service, day);
  }

  // ── Past problems ────────────────────────────────────────────────────────

  const steps = (updates) =>
    updates
      .map(
        (update) =>
          `<li><time>${clock(update.at)}</time> · <b>${escapeHtml(STEP_WORDS[update.step] ?? update.step)}:</b> ${escapeHtml(update.text)}</li>`,
      )
      .join("");

  let showAll = false;

  function renderPast(data) {
    const past = data.incidents.filter((incident) => incident.resolved_at);
    const shown = showAll ? past : past.slice(0, 5);
    $("[data-past]").innerHTML = past.length
      ? shown
          .map(
            (incident) => `
          <article class="inc">
            <div class="inc-head">
              <h3 class="inc-title">${escapeHtml(incident.title)}</h3>
              <span class="pill" data-state="ok">${ICONS.ok}Fixed</span>
            </div>
            <p class="inc-meta">${dateTime(incident.started_at)} · Lasted ${lasted(incident.started_at, incident.resolved_at)} · Affected: ${escapeHtml(namesOf(data, incident.services))}</p>
            <ol class="inc-steps">${steps(incident.updates)}</ol>
          </article>`,
          )
          .join("")
      : '<p class="st-empty">No problems in the last 90 days.</p>';
    $("[data-more]").hidden = showAll || past.length <= 5;
  }

  // ── Loading ──────────────────────────────────────────────────────────────

  let data = null;

  function render() {
    renderHero(data);
    renderNow(data);
    renderServices(data);
    renderPast(data);
  }

  async function load() {
    try {
      const response = await fetch(RPC_URL, {
        method: "POST",
        headers: { apikey: PUBLISHABLE_KEY, "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      data = await response.json();
      render();
    } catch {
      // Keep the last good answer on screen; only a page that never loaded says so.
      if (data) return;
      setHero(
        "unknown",
        "We can't load the status right now",
        "This page couldn't reach our servers. If the app isn't working either, parts of Hormachuelos may be down. We'll keep trying every minute.",
        "",
      );
      $("[data-services]").innerHTML = '<li class="st-empty">The service list will show up as soon as we can reach our servers.</li>';
      $("[data-past]").innerHTML = "";
    }
  }

  void load();
  setInterval(() => void load(), MIN_MS);

  // ── Controls ─────────────────────────────────────────────────────────────

  document.addEventListener("click", (event) => {
    if (!data) return;
    const rangeButton = event.target.closest("[data-range]");
    if (rangeButton) {
      range = Number(rangeButton.dataset.range);
      picked = null;
      renderServices(data);
      return;
    }
    const bar = event.target.closest(".bar");
    if (bar) showDay(data, bar);
    if (event.target.closest("[data-more]")) {
      showAll = true;
      renderPast(data);
    }
  });

  document.addEventListener("pointerover", (event) => {
    const bar = event.target.closest(".bar");
    if (data && bar && event.pointerType === "mouse") showDay(data, bar);
  });
})();
