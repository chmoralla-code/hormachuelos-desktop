// The receipt page: reads one approved order through order_receipt() - the id
// and the private token both ride in the link from the approval email - puts
// it on the paper, then feeds the paper out of the printer.
//
// Every value goes on the page as text, never as markup.
(function () {
  const RPC_URL =
    "https://harkwgkotfovpsctoxuy.supabase.co/rest/v1/rpc/order_receipt";
  const PUBLISHABLE_KEY = "sb_publishable_hniBYlS7ybGeu4qPQe7kUg_yGaxn5qc";

  const title = document.getElementById("rc-title");
  const paper = document.getElementById("paper");
  const feed = document.getElementById("paper-feed");
  const light = document.getElementById("printer-light");
  const actions = document.getElementById("rc-actions");
  const errorBox = document.getElementById("rc-error");

  const peso = (amount) => "₱" + Number(amount || 0).toLocaleString("en-PH");
  const day = (iso) =>
    new Date(iso).toLocaleDateString("en-PH", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  const dayTime = (iso) =>
    new Date(iso).toLocaleString("en-PH", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });

  /** 280000000 -> "280M"; the allowance reads the way the app shows it. */
  function tokens(count) {
    const value = Number(count) || 0;
    if (value >= 1e9) return Number((value / 1e9).toFixed(2)) + "B";
    if (value >= 1e6) return Math.round(value / 1e6) + "M";
    return value.toLocaleString("en-PH");
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function row(label, value, strong) {
    const line = make("div", "pr-row" + (strong ? " pr-strong" : ""));
    line.append(make("span", "pr-label", label), make("span", "pr-value", value));
    return line;
  }

  /** Bars drawn from the order id: the same id always prints the same code. */
  function barcode(id) {
    const bars = make("div", "pr-barcode");
    let seed = 0;
    for (const ch of String(id)) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
    for (let index = 0; index < 46; index += 1) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      const bar = make("span");
      bar.style.width = 1 + ((seed >>> 8) % 3) + "px";
      bar.style.marginRight = 1 + ((seed >>> 12) % 3) + "px";
      bars.appendChild(bar);
    }
    return bars;
  }

  function fill(receipt) {
    paper.replaceChildren();
    const head = make("header", "pr-head");
    head.append(
      make("p", "pr-brand", "HORMACHUELOS"),
      make("p", "pr-sub", "Payment receipt"),
      make("p", "pr-no", "No. " + receipt.id)
    );
    paper.appendChild(head);

    paper.appendChild(make("div", "pr-rule"));
    paper.append(
      row("Paid on", dayTime(receipt.paid_at)),
      row("Billed to", receipt.email),
      row("Paid with", { paypal: "PayPal", paymongo: "QR Ph", dodo: "Card" }[receipt.method] || "GCash")
    );

    paper.appendChild(make("div", "pr-rule"));
    paper.append(
      row("Plan", receipt.plan_label + " · monthly", true),
      row("Covers", day(receipt.paid_at) + " – " + day(receipt.period_end)),
      row("Weekly allowance", tokens(receipt.weekly_tokens) + " tokens")
    );
    if (receipt.tagline) paper.appendChild(make("p", "pr-tagline", receipt.tagline));

    const features = Array.isArray(receipt.features) ? receipt.features : [];
    if (features.length) {
      paper.appendChild(make("p", "pr-section", "Your plan includes"));
      const list = make("ul", "pr-features");
      for (const feature of features) list.appendChild(make("li", null, String(feature)));
      paper.appendChild(list);
    }

    paper.appendChild(make("div", "pr-rule pr-rule-double"));
    const total = row("TOTAL", peso(receipt.amount_php), true);
    total.classList.add("pr-total");
    paper.appendChild(total);
    paper.appendChild(make("p", "pr-stamp", "PAID"));

    paper.appendChild(barcode(receipt.id));
    paper.appendChild(make("p", "pr-thanks", "Thank you for choosing HORMACHUELOS."));
    paper.appendChild(make("p", "pr-foot", "Keep this receipt for your records."));
  }

  function fail(message) {
    title.textContent = "We could not open this receipt";
    feed.hidden = true;
    light.classList.add("off");
    errorBox.hidden = false;
    errorBox.textContent = message;
    actions.hidden = false;
    document.getElementById("rc-print").hidden = true;
  }

  function print() {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const done = () => {
      light.classList.remove("busy");
      light.classList.add("done");
      title.textContent = "Here is your receipt";
      actions.hidden = false;
    };
    if (reduced) {
      feed.classList.add("printed");
      done();
      return;
    }
    light.classList.add("busy");
    // The paper's height decides how long the feed runs, so a long feature
    // list prints at the same pace as a short one.
    const seconds = Math.min(5.5, Math.max(2.6, paper.offsetHeight / 190));
    feed.style.setProperty("--feed-time", seconds + "s");
    feed.classList.add("parked");
    // Two frames: the paper is parked above the slot before the feed starts.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        feed.classList.remove("parked");
        feed.classList.add("printing");
        paper.addEventListener("animationend", done, { once: true });
        // Belt and braces: the buttons never wait on an animation event.
        setTimeout(done, seconds * 1000 + 400);
      })
    );
  }

  async function load() {
    const params = new URLSearchParams(location.search);
    const id = (params.get("order") || "").trim();
    const token = (params.get("t") || "").trim();
    if (!id || !/^[0-9a-f-]{36}$/i.test(token)) {
      fail("This link is incomplete. Open the View receipt button in your approval email again.");
      return;
    }
    try {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: {
          apikey: PUBLISHABLE_KEY,
          Authorization: "Bearer " + PUBLISHABLE_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_id: id, p_token: token }),
      });
      if (!res.ok) {
        fail(
          "This receipt link is not valid. It only opens for approved orders - " +
            "open the View receipt button in your approval email again, or check your orders in your account."
        );
        return;
      }
      const receipt = await res.json();
      fill(receipt);
      print();
    } catch (err) {
      fail("We could not reach the receipt right now. Check your connection and try again.");
    }
  }

  document.getElementById("rc-print").addEventListener("click", () => window.print());
  void load();
})();
