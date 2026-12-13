(() => {
  const root = document.getElementById("usageChart");
  if (!root) return;

  // Monthly allowance per plan, in meter units (plan_catalog).
  const PLANS = [
    { id: "lite", label: "Lite", price: "₱99", units: 636.5e6 },
    { id: "pro", label: "Plus", price: "₱560", units: 3.6e9 },
    { id: "pro5x", label: "Pro", price: "₱1,400", units: 9e9 },
    { id: "pro10x", label: "Max 5x", price: "₱2,800", units: 14.4e9 },
    { id: "pro20x", label: "Max 10x", price: "₱5,600", units: 25.2e9 },
    { id: "max20x", label: "Max 20x", price: "₱11,200", units: 43.2e9 },
  ];
  const PLUS_UNITS = 3.6e9;
  const MODELS = [
    // Free during daily free hours; outside free hours, metered at maker list
    // price (AT_LIST_PRICE.plusUsd = 560 / 62, 1x <=100K and 5x >100K).
    {
      label: "Haiku 5.5",
      mark: "anthropic",
      price: [0.1, 0.5, 0.01],
      plusUsd: 560 / 62,
      go: 15,
      free: true,
      note: ["Official price after", "1× ≤100K · 5× >100K"],
    },
    { label: "Kimi K2.7 Code", mark: "moonshotai", price: [0.95, 4, 0.19], plusUsd: 150, go: 60 },
    { label: "Qwen3.7 Plus", mark: "alibaba", price: [0.42, 1.69, 0.085], plusUsd: 150, go: 60 },
    { label: "MiniMax M3", mark: "minimax", price: [0.6, 2.4, 0.12], plusUsd: 150, go: 60, cc: 47 },
    { label: "GPT-6 Luna", mark: "openai", price: [0.1, 0.5, 0.01], plusUsd: 150, go: 15 },
    { label: "GLM-5.3 Flash", mark: "zai", price: [0.15, 0.5, 0.03], plusUsd: 150, go: 60 },
    // Everyday since 4 Dec 2026, on GLM-5.3's card (20261204130000).
    { label: "GLM-5.4", mark: "zai", price: [1.4, 4.4, 0.26], plusUsd: 150 },
    { label: "MiniMax M4", mark: "minimax", price: [0.8, 3.1, 0.05], plusUsd: 150 },
    { label: "DeepSeek V4.1 Flash", mark: "deepseek", price: [0.15, 0.6, 0.015], plusUsd: 150, go: 100, cc: 60, free: true },
    // Sold on GPT-5.5's card and burns at the same ceiling (config.rs, usage.rs
    // and 20261101193000), so its figures match GPT-5.5's on every plan.
    { label: "DeepSeek V4.1 Flash 1017 Uncensored", mark: "deepseek", price: [5, 30, 0.5], plusUsd: 80 },
    { label: "DeepSeek V4.1 Flash 1017-Fast", mark: "deepseek", price: [0.3, 1.2, 0.006], plusUsd: 80 },
    { label: "Claude Opus 4.7", mark: "anthropic", price: [5, 25, 0.5], plusUsd: 80 },
    { label: "Claude Opus 4.6", mark: "anthropic", price: [5, 25, 0.5], plusUsd: 80 },
    { label: "Grok 4.7", mark: "xai", price: [2, 6, 0.5], plusUsd: 80 },
    { label: "Grok 4.6", mark: "xai", price: [2, 6, 0.5], plusUsd: 80 },
    { label: "GPT-5.6 Sol", mark: "openai", price: [4, 20, 0.4], plusUsd: 80 },
    { label: "Claude Sonnet 4.6", mark: "anthropic", price: [3, 15, 0.3], plusUsd: 80 },
    { label: "Gemini 4 Argon", mark: "google", price: [2, 10, 0.2], plusUsd: 80 },
    { label: "Qwen 3.8 Max 0902", mark: "alibaba", price: [2, 6, 0.25], plusUsd: 80 },
    { label: "GLM 5.3", mark: "zai", price: [1.4, 4.4, 0.26], plusUsd: 80 },
  ];
  const REQUEST_TOKENS = 24e3;
  const LOG_MIN = 2, LOG_MAX = 6; // 100 .. 1M requests
  // Typical agent call: 850 fresh input, 160 output, 49,000 cached tokens.
  const MIX = [850, 160, 49000], MIX_TOTAL = 50010;

  const listPerM = (m) => (MIX[0] * m.price[0] + MIX[1] * m.price[1] + MIX[2] * m.price[2]) / MIX_TOTAL;
  const requestsFor = (m, dollars) => (dollars / listPerM(m)) * 1e6 * 7 / 30 / REQUEST_TOKENS;
  const width = (n) => Math.max(2, Math.min(100, (Math.log10(Math.max(n, 100)) - LOG_MIN) / (LOG_MAX - LOG_MIN) * 100));
  const num = (n) => Math.round(n).toLocaleString("en-US");
  const USD_TO_PHP = 62; // USD_TO_PHP in usage.rs, METER.usdToPhp in config.js
  const money = (v) => "₱" + Math.round(v * USD_TO_PHP).toLocaleString("en-PH");
  const bar = (cls, pct) => `<div class="uc-bar ${cls}"><b style="width:${pct}%"></b></div>`;
  // Rows whose bars are drawn by dollars against each other: the $60 bars are
  // well under the $150 one, which the log scale barely showed.
  const MONEY_BARS = new Set(["GLM-5.3 Flash", "DeepSeek V4.1 Flash"]);

  const tabs = root.querySelector(".uc-tabs");
  const rows = root.querySelector(".uc-rows");
  const more = root.querySelector(".uc-more-rows");
  const toggle = root.querySelector(".uc-more button");
  const youLabel = root.querySelector(".uc-you-label");
  const axis = root.querySelector(".uc-axis-scale");
  for (const [v, label] of [[100, "100"], [1e3, "1K"], [1e4, "10K"], [1e5, "100K"], [1e6, "1M"]]) {
    const s = document.createElement("span");
    s.textContent = label;
    s.style.left = width(v) + "%";
    axis.appendChild(s);
  }

  function row(m, plan) {
    const scale = plan.units / PLUS_UNITS;
    const usd = m.plusUsd * scale;
    const you = requestsFor(m, usd);
    const el = document.createElement("div");
    el.className = "uc-row";
    let stack = bar("", width(you));
    let lines = `<span class="is-you">${num(you)}</span>`;
    let cash = `<span class="is-you">${money(usd)}</span>`;
    if (m.go) {
      const ccUsd = m.cc ?? m.go;
      if (MONEY_BARS.has(m.label)) {
        stack += bar("is-go", width(you) * m.go / usd) + bar("is-cc", width(you) * ccUsd / usd);
      } else {
        stack += bar("is-go", width(requestsFor(m, m.go))) + bar("is-cc", width(requestsFor(m, ccUsd)));
      }
      lines += `<span>${num(requestsFor(m, m.go))}</span><span>${num(requestsFor(m, ccUsd))}</span>`;
      cash += `<span>${money(m.go)}</span><span>${money(ccUsd)}</span>`;
    }
    const hours = window.HORMA_CONFIG?.freeHours?.(plan.id);
    const freeTag = hours ? `Unlimited ${hours}h/day` : "Unlimited in free hours";
    const notes = Array.isArray(m.note) ? m.note : m.note ? [m.note] : [];
    const tag = [
      m.free ? `<span class="uc-tag is-free">${freeTag}</span>` : "",
      ...notes.map((text) => `<span class="uc-tag">${text}</span>`),
    ].join("");
    const name = tag
      ? `<span class="uc-name"><span>${m.label}</span><span class="uc-tags">${tag}</span></span>`
      : `<span>${m.label}</span>`;
    el.innerHTML = `<div class="uc-model"><span class="uc-mark"><img src="assets/providers/${m.mark}.svg" alt=""></span>${name}</div>
      <div class="uc-stack">${stack}</div><div class="uc-lines">${lines}</div><div class="uc-lines is-money">${cash}</div>`;
    return el;
  }

  function fusionRow() {
    const el = document.createElement("div");
    el.className = "uc-row";
    const inf = (you) => `<span class="${you ? "is-you " : ""}is-inf">∞</span>`;
    el.innerHTML = `<div class="uc-model"><span class="uc-mark is-house"><img src="assets/icon-96.png" alt=""></span><span class="uc-name"><span>HORMACHUELOS Fusion</span><span class="uc-tags"><span class="uc-tag is-free">Free</span><span class="uc-tag">While capacity lasts</span></span></span></div>
      <div class="uc-stack">${bar("", 100)}</div>
      <div class="uc-lines">${inf(true)}</div><div class="uc-lines is-money">${inf(true)}</div>`;
    return el;
  }

  function render(plan) {
    for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.id === plan.id));
    youLabel.textContent = `HORMACHUELOS ${plan.label}`;
    const sorted = [...MODELS].sort((a, b) => requestsFor(a, a.plusUsd) - requestsFor(b, b.plusUsd));
    rows.replaceChildren(...sorted.filter((m) => m.go).map((m) => row(m, plan)), fusionRow());
    const rest = sorted.filter((m) => !m.go);
    const group = document.createElement("p");
    group.className = "uc-group";
    group.textContent = "ONLY ON HORMACHUELOS";
    more.replaceChildren(group, ...rest.map((m) => row(m, plan)));
    toggle.textContent = more.hidden ? `Show ${rest.length} more models` : "Show fewer models";
  }

  toggle.addEventListener("click", () => {
    more.hidden = !more.hidden;
    toggle.setAttribute("aria-expanded", String(!more.hidden));
    toggle.textContent = more.hidden ? `Show ${more.children.length - 1} more models` : "Show fewer models";
  });
  for (const plan of PLANS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "uc-tab";
    b.setAttribute("role", "tab");
    b.dataset.id = plan.id;
    b.innerHTML = `${plan.label}<small>${plan.price}</small>`;
    b.addEventListener("click", () => render(plan));
    tabs.appendChild(b);
  }
  render(PLANS[1]);
})();
