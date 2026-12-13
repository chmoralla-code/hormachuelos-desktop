// plans.html's plan cards, repainted from the dashboard's tier list.
//
// config.js is the one writer of prices; these cards add the windows that
// ride on the same list (public_config computes them with the plan functions
// the caps themselves use). If the request never lands, the printed cards
// stand - a failure here is silent on purpose, like config.js itself.
(function () {
  const config = window.HORMA_CONFIG;
  if (!config) return;

  const peso = (amount) => "₱" + Number(amount).toLocaleString("en-PH");

  /** 1.2B / 280M: the size a token count reads at. */
  const fmt = (count) => {
    if (count >= 1_000_000_000) return `${Math.round(count / 100_000_000) / 10}B`;
    return `${Math.round(count / 1_000_000)}M`;
  };

  /** 365 / 12 / 7: a month holds about 4.33 weeks of rolling windows. */
  const WEEKS_PER_MONTH = 4.33;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // The Roblox card's title is the game's own chunky red wordmark instead of
  // plain type: six heavy letters laid out by hand, the second O tipped on its
  // corner the way the real logo does. Drawn inline so there is no image to
  // load, nothing to fail, and it stays sharp at any size.
  const ROBLOX_MARK =
    '<svg class="pl-wordmark" viewBox="0 0 272 84" role="img" aria-label="Roblox" focusable="false">' +
    '<g fill="#e2231a" stroke="#e2231a" stroke-width="2.5" stroke-linejoin="round"' +
    ' font-family="Inter, Segoe UI, Arial Black, sans-serif" font-weight="900"' +
    ' font-size="64" text-anchor="middle" style="letter-spacing:-3px">' +
    '<text x="24" y="67">R</text>' +
    '<text x="70" y="68" font-size="70" transform="rotate(-17 70 36)">O</text>' +
    '<text x="116" y="67">B</text>' +
    '<text x="158" y="67">L</text>' +
    '<text x="204" y="67">O</text>' +
    '<text x="250" y="67">X</text>' +
    '</g></svg>';

  function fact(label, value) {
    const li = el("li", null, label + " ");
    li.append(el("b", null, value));
    return li;
  }

  function planCard(plan) {
    const isFeatured = plan.style === "featured";
    // A "was" price only shows when it really was higher (plan_catalog says
    // the same, and config.js drops a compare_at that is not above amount).
    const was = Number(plan.compare_at) > Number(plan.amount) ? Number(plan.compare_at) : null;
    const classes = ["pl-card"];
    if (isFeatured) classes.push("is-featured");
    if (was) classes.push("is-promo");
    const card = el("article", classes.join(" "));
    if (plan.badge) card.append(el("span", "pl-badge", plan.badge));
    if (was) card.append(el("span", "pl-promo-flag", "PROMO"));

    // On promo: old price struck through, new price big and in the accent,
    // the money saved counted in a pill - the shape style.css gives the home
    // page's cards (.amount-was / .amount-save).
    const price = el("p", "pl-price");
    if (was) price.append(el("s", "pl-was", peso(was)));
    // The new price and "/month" travel together, so a narrow card drops the
    // whole pair onto its own line instead of leaving "/month" stranded.
    const now = el("span", "pl-now-line");
    now.append(el("b", "pl-now", peso(plan.amount)), el("small", null, "/month"));
    price.append(now);
    const save = was ? el("span", "pl-save", `Save ${peso(was - plan.amount)}`) : null;

    const main = el("div", "pl-main", `${fmt(plan.weekly_tokens)} tokens`);
    main.append(el("small", null, "every week"));

    // Daily is half again the even split (daily_and_5h_plus_half.sql); the
    // The 5-hour pace is paused for new purchases, so no figure is shown.
    const facts = el("ul", "pl-facts");
    facts.append(
      fact("or Daily", `${fmt((plan.weekly_tokens / 7) * 1.5)} a day`),
      fact("A month", `≈${fmt(plan.weekly_tokens * WEEKS_PER_MONTH)}`)
    );
    for (const line of config.everyPlan || []) facts.append(el("li", null, line));

    // "Lite (limited time)" reads as "Choose Lite" on the button.
    const choose = el("a", "pl-choose", `Choose ${plan.label.replace(/\s*\(.*\)\s*$/, "")}`);
    choose.href = "index.html#pricing";

    const name = plan.id === "roblox" ? el("h2", "pl-name is-wordmark") : el("h2", "pl-name", plan.label);
    if (plan.id === "roblox") name.innerHTML = ROBLOX_MARK;
    card.append(name, price);
    if (save) card.append(save);
    card.append(main, facts, choose);
    return card;
  }

  config.ready.then((cfg) => {
    const plans = (cfg.plans || []).filter((plan) => plan.weekly_tokens > 0);
    if (!plans.length) return;
    const cards = document.querySelector("[data-plan-cards]");
    if (cards) cards.replaceChildren(...plans.map(planCard));
  });
})();
