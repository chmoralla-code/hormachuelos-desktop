/**
 * Balance + boosting services: the /boost shop card, the Boosting and Balance
 * panels, and the top-up hand-off.
 *
 * Money rule: everything here runs only from a person's click. No agent tool,
 * skill or model reply can reach these calls; main.ts wires them to the
 * composer command and the Account menu, nothing else.
 *
 * The server (supabase/functions/boosts and the wallet_* / boost_* functions)
 * sets every price; the app only shows what it answers. When any of it is
 * missing or switched off, wallet_features() reads as off and nothing shows.
 */
import "./boosts.css";
import { cloud, callFunction } from "../cloud";
import { api } from "../ipc";
import { askText } from "./confirm";
import { icon } from "./icons";
import { showToast } from "./toast";

export interface WalletFeatures {
  balance: boolean;
  boosts: boolean;
}

const FEATURES_OFF: WalletFeatures = { balance: false, boosts: false };

/** The owner's switches. Any failure (not deployed yet, offline) reads as off. */
export async function pullWalletFeatures(): Promise<WalletFeatures> {
  try {
    const { data, error } = await cloud.rpc("wallet_features");
    if (error || !data) return FEATURES_OFF;
    return { balance: data.balance === true, boosts: data.boosts === true };
  } catch {
    return FEATURES_OFF;
  }
}

// shortcut: top-ups finish on the website, because paymongo-checkout's CORS
// list has no app origin; add the app origin there to pay inside the app.
const TOP_UP_URL = "https://hormachuelos.com/account.html#balance";

const STATUS_WORDS: Record<string, string> = {
  placing: "Sending",
  pending: "Queued",
  processing: "In progress",
  completed: "Completed",
  cancelled: "Cancelled - refunded",
  failed: "Not placed - refunded"
};
const ACTIVE = new Set(["placing", "pending", "processing"]);

/**
 * How far a boost has got, from the supplier's "remains" (passed on by
 * PinoyBoosting). Null while there is no count to go by.
 */
function progressOf(order: any): { pct: number; delivered: number; left: number } | null {
  const status = String(order?.status ?? "");
  const quantity = Number(order?.quantity) || 0;
  if (status === "completed") {
    // Partly delivered (the supplier stopped early): the rest was refunded.
    const left = Math.min(quantity, Math.max(0, Number(order?.remains) || 0));
    const delivered = quantity - left;
    return { pct: left ? Math.floor((delivered / Math.max(quantity, 1)) * 100) : 100, delivered, left };
  }
  if (status === "cancelled" || status === "failed" || quantity <= 0) return null;
  if (order?.remains === null || order?.remains === undefined || order?.remains === "") return null;
  const left = Math.min(quantity, Math.max(0, Number(order.remains) || 0));
  const delivered = quantity - left;
  // 100% is for a finished order only; a nearly done one stays at 99.
  return { pct: Math.min(99, Math.floor((delivered / quantity) * 100)), delivered, left };
}

/** The status as a coloured tag with a dot. */
function statusPill(status: string): HTMLElement {
  const pill = make("span", `boost-pill boost-pill-${status}`);
  pill.appendChild(make("span", "boost-pill-dot"));
  pill.appendChild(document.createTextNode(STATUS_WORDS[status] ?? status));
  return pill;
}

/** A progress bar: the real percentage when known, otherwise what stage it is at. */
function progressBar(order: any, big = false): HTMLElement | null {
  const status = String(order?.status ?? "");
  if (status === "cancelled" || status === "failed") return null;
  const box = make("span", `boost-progress-bar${big ? " big" : ""} ${status}`);
  const track = make("span", "boost-bar-track");
  const fill = make("span", "boost-bar-fill");
  track.appendChild(fill);
  const label = make("span", "boost-bar-label");
  const known = progressOf(order);
  if (known) {
    fill.style.width = `${known.pct}%`;
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(known.pct));
    label.appendChild(make("strong", "", `${known.pct}%`));
    label.appendChild(
      document.createTextNode(
        known.pct === 100
          ? " done"
          : status === "completed"
            ? ` · ${count(known.delivered)} of ${count(Number(order.quantity))} delivered, the rest refunded`
            : known.left === 0
              ? " · finishing"
              : ` done · ${count(known.delivered)} of ${count(Number(order.quantity))} delivered`
      )
    );
  } else if (status === "processing") {
    box.classList.add("moving");
    label.textContent = "Delivering...";
  } else {
    label.textContent = status === "placing" ? "Sending your order..." : "Waiting to start";
  }
  box.append(track, label);
  return box;
}

const KIND_WORDS: Record<string, string> = {
  topup: "Top up",
  boost_charge: "Boost",
  boost_refund: "Boost refund",
  boost_adjust: "Boost correction",
  usage: "Usage after your plan",
  admin_adjust: "Correction by HORMACHUELOS"
};

const DRAFT_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** A new order's id, made once per review step and resent on every retry. */
export function newDraftId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `BO-${Array.from(bytes, (byte) => DRAFT_ALPHABET[byte % DRAFT_ALPHABET.length]).join("")}`;
}

export function peso(value: unknown): string {
  const n = Number(value) || 0;
  return `₱${n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function count(value: unknown): string {
  return (Number(value) || 0).toLocaleString("en-PH");
}

/**
 * Marketing price scale (owner, 24 Nov 2026): the "regular" price shown
 * crossed out is computed on screen only, never charged. A real-time
 * competitor/benchmark source can replace BENCHMARK_LABEL later.
 */
const BENCHMARK_FACTOR = 2;
/** How much the customer saves against the crossed-out price. */
const DISCOUNT_PCT = Math.round((1 - 1 / BENCHMARK_FACTOR) * 100);
const BENCHMARK_LABEL = "Regular price";

/**
 * A service name as plain words: suppliers write in styled Unicode letters
 * (𝐁𝐨𝐥𝐝, 𝘐𝘵𝘢𝘭𝘪𝘤), which NFKC turns back into ordinary ones, and join parts
 * with "~". Display only: orders are matched on the name as the catalog sends it.
 */
export function plainName(text: unknown): string {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/\s*~\s*/g, " · ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The crossed-out "regular" price for an amount we charge. */
function beforePrice(amount: unknown): number | null {
  const n = Number(amount);
  return Number.isFinite(n) && n > 0 ? Math.round(n * BENCHMARK_FACTOR * 100) / 100 : null;
}

/** Two price lines: "before" struck through, then what the customer pays. */
function pricePair(paid: unknown, note = ""): HTMLElement {
  const box = make("span", "boost-price-pair");
  const before = beforePrice(paid);
  if (before !== null) {
    const was = make(
      "s",
      "boost-price-was",
      `${BENCHMARK_LABEL} ${peso(before)}`
    );
    was.title = "What this would cost elsewhere";
    box.appendChild(was);
  }
  const now = make("strong", "boost-price-now", peso(paid));
  now.appendChild(make("span", "boost-price-save", `${DISCOUNT_PCT}% off`));
  box.appendChild(now);
  if (note) box.appendChild(make("span", "boost-price-note", note));
  return box;
}

function when(value: unknown): string {
  const date = new Date(String(value ?? ""));
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label: string, className: string, run: () => void, iconName?: string): HTMLButtonElement {
  const node = make("button", className);
  node.type = "button";
  if (iconName) node.appendChild(icon(iconName, 14));
  node.appendChild(document.createTextNode(label));
  node.addEventListener("click", run);
  return node;
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    showToast("Copied");
  } catch {
    showToast("Could not copy", true);
  }
}

/** A signed-in RPC; the error comes back as plain words. */
async function rpc(name: string, args: Record<string, unknown> = {}): Promise<{ data: any; error: string | null }> {
  try {
    const { data, error } = await cloud.rpc(name, args);
    if (error) return { data: null, error: error.message || "Something went wrong. Try again." };
    return { data, error: null };
  } catch {
    return { data: null, error: "Can't reach the server. Check your connection and try again." };
  }
}

/** The boosts edge function, with a plain message for every failure. */
async function boosts(body: Record<string, unknown>): Promise<{ status: number; data: any; message: string }> {
  const { status, data } = await callFunction("boosts", body);
  const told = typeof data?.message === "string" ? data.message : "";
  let message = "";
  if (status === 0) message = "Can't reach the server. Check your connection and try again.";
  else if (status === 401) message = "Log in first.";
  else if (status === 404 && data?.error === "unavailable") message = "Boosts are not available right now.";
  else if (status === 429) message = told || "Too many boosts at once. Wait a minute and try again.";
  else if (status === 503) message = "Boosts are busy right now. Try again in a minute.";
  else if (status >= 400) message = told || "Something went wrong. Your Balance is safe; try again.";
  return { status, data, message };
}

/**
 * Top up: the payment finishes on the website's Balance page in the browser.
 * The caller refreshes when the app gets focus back (whenBack).
 */
export function openTopUp() {
  void api.openExternal(TOP_UP_URL).catch(() => {});
  showToast("Finish the top up in your browser. Your Balance updates when you come back.");
}

/** Run `fn` each time the app window comes back to the front; returns the stop. */
function whenBack(fn: () => void): () => void {
  const onFocus = () => fn();
  const onVisible = () => {
    if (document.visibilityState === "visible") fn();
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

// ── the shop card ──────────────────────────────────────────────────────────

/** Each platform's own site, for its logo (the same site-logo lookup web search uses). */
const PLATFORM_HOSTS: Record<string, string> = {
  facebook: "facebook.com",
  instagram: "instagram.com",
  tiktok: "tiktok.com",
  youtube: "youtube.com",
  x: "x.com",
  telegram: "telegram.org",
  twitch: "twitch.tv",
  shopee: "shopee.ph",
  spotify: "spotify.com",
  linkedin: "linkedin.com",
  discord: "discord.com",
};
const logoCache = new Map<string, Promise<string | null>>();

/** A platform's logo: a globe until (and unless) the site's own logo arrives. */
function platformLogo(platform: string): HTMLElement {
  const box = make("span", "boost-logo");
  // Threads' site gives no logo; its mark is an "@", so draw that.
  if (platform === "threads") {
    box.classList.add("has-img", "boost-logo-at");
    box.textContent = "@";
    return box;
  }
  box.appendChild(icon("globe", 16));
  const host = PLATFORM_HOSTS[platform];
  if (!host) return box;
  let ask = logoCache.get(host);
  if (!ask) {
    ask = api.siteIcon(host).catch(() => null);
    logoCache.set(host, ask);
  }
  void ask.then((src) => {
    if (!src) return;
    const img = make("img");
    img.alt = "";
    img.src = src;
    box.replaceChildren(img);
    box.classList.add("has-img");
  });
  return box;
}

/** The platforms' rules, said once at the foot of a list. */
function rulesNote(): HTMLElement {
  const note = make("p", "boost-rules");
  note.appendChild(icon("shield", 13));
  note.appendChild(
    document.createTextNode("Social networks' rules forbid fake engagement, and accounts can be limited.")
  );
  return note;
}

interface Service {
  service: number | string;
  name: string;
  category?: string;
  platform: string;
  rate: number;
  min: number;
  max: number;
  desc?: string;
}

interface BestSeller {
  kind: string;
  label: string;
  service: number | string;
  count: number;
  /** pick = the owner's choice; best_seller = most ordered; recommended = the supplier's label. */
  why: "pick" | "best_seller" | "recommended" | "cheapest";
}

interface Platform {
  platform: string;
  label: string;
  count: number;
  top: Array<number | string>;
  best?: BestSeller[];
  services: Service[];
}

const BADGES: Record<string, string> = { pick: "Best seller", best_seller: "Best seller", recommended: "Recommended", cheapest: "Lowest price" };

interface Quote {
  service: number | string;
  name: string;
  link: string;
  quantity: number;
  amount_php: number;
  balance_php: number;
  short_php: number;
}

export interface ShopStart {
  /** Words typed after /boost: a platform name and/or search words. */
  query?: string;
  /** "Order again": the platform, service name, link and amount of an old order. */
  again?: { platform: string; title: string; link: string; quantity: number };
}

/** How many service rows a list draws before asking for a narrower search. */
const SERVICE_ROWS = 60;
/** The pause after typing before the link and amount are checked. */
const QUOTE_PAUSE_MS = 600;

/**
 * The /boost shop, drawn into `host` (a live card in the chat). Platform ->
 * service -> link and amount -> review -> done.
 */
export function mountBoostShop(
  host: HTMLElement,
  start: ShopStart,
  openBoosting: () => void,
  /** The card's "How it works": the Boost guide (welcome-tour.ts). */
  onGuide?: () => void
): void {
  host.classList.add("boost-card");
  host.setAttribute("role", "region");
  host.setAttribute("aria-label", "Boost shop");

  let platforms: Platform[] = [];
  let balance: number | null = null;
  let refreshStep: (() => void) | null = null;
  // shortcut: the focus listener lives as long as the app (chat nodes detach
  // on every thread switch, so there is no "closed" moment); it only re-quotes.
  whenBack(() => refreshStep?.());

  const head = make("div", "boost-head");
  const title = make("div", "boost-title");
  const badge = make("span", "boost-badge");
  badge.appendChild(icon("zap", 15));
  const titleWords = make("span", "boost-title-words");
  titleWords.appendChild(make("span", "boost-title-name", "Boost"));
  titleWords.appendChild(make("span", "boost-title-sub", "Social media growth"));
  title.appendChild(badge);
  title.appendChild(titleWords);
  if (onGuide) title.appendChild(button("How it works", "boost-guide", onGuide, "book"));
  const balanceLine = make("div", "boost-balance");
  const balanceWords = make("span", "boost-balance-words");
  balanceWords.appendChild(make("span", "boost-balance-label", "Balance"));
  const balanceText = make("span", "boost-balance-amount", "...");
  balanceWords.appendChild(balanceText);
  balanceLine.appendChild(balanceWords);
  balanceLine.appendChild(button("Top up", "btn boost-small boost-topup", openTopUp, "plus"));
  head.appendChild(title);
  head.appendChild(balanceLine);
  // Where the order is: Platform > Service > Details > Review.
  const STEPS = ["Platform", "Service", "Details", "Review"];
  const progress = make("ol", "boost-progress");
  progress.setAttribute("aria-label", "Order steps");
  progress.hidden = true;
  const stepNodes = STEPS.map((label, index) => {
    const node = make("li", "boost-progress-step");
    node.appendChild(make("span", "boost-progress-num", String(index + 1)));
    node.appendChild(make("span", "boost-progress-label", label));
    progress.appendChild(node);
    return node;
  });
  const body = make("div", "boost-body");
  host.replaceChildren(head, progress, body);

  const showBalance = (value: unknown) => {
    if (value === undefined || value === null || !Number.isFinite(Number(value))) return;
    balance = Number(value);
    balanceText.textContent = peso(balance);
  };

  /** Marks the current step (0-3); -1 hides the bar (errors, order sent). */
  const markStep = (current: number) => {
    progress.hidden = current < 0;
    stepNodes.forEach((node, index) => {
      node.classList.toggle("done", index < current);
      node.classList.toggle("now", index === current);
      if (index === current) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    });
  };

  const screen = (heading: string, back?: () => void, step = -1): HTMLElement => {
    refreshStep = null;
    markStep(step);
    const top = make("div", "boost-step-head");
    if (back) {
      const backBtn = button("Back", "boost-back", back, "chevron");
      backBtn.setAttribute("aria-label", "Back");
      top.appendChild(backBtn);
    }
    top.appendChild(make("h3", "boost-step-title", heading));
    body.replaceChildren(top);
    return body;
  };

  const problem = (text: string, retry?: () => void) => {
    const root = screen("Boost");
    root.appendChild(make("p", "boost-error", text));
    if (retry) root.appendChild(button("Try again", "btn secondary", retry, "refresh"));
  };

  const findPlatform = (word: string) =>
    platforms.find(
      (item) => item.platform.toLowerCase() === word || item.label.toLowerCase().replace(/\s+/g, "") === word
    );

  // ── platforms
  const showPlatforms = () => {
    const root = screen("Choose a platform", undefined, 0);
    const grid = make("div", "boost-tiles");
    for (const platform of platforms) {
      const tile = make("button", "boost-tile");
      tile.type = "button";
      tile.appendChild(platformLogo(platform.platform));
      const words = make("span", "boost-tile-words");
      words.appendChild(make("span", "boost-tile-name", platform.label));
      words.appendChild(make("span", "boost-tile-count", `${count(platform.count)} services`));
      tile.appendChild(words);
      const arrow = icon("chevron", 14);
      arrow.classList.add("boost-tile-arrow");
      tile.appendChild(arrow);
      tile.addEventListener("click", () => showServices(platform, ""));
      grid.appendChild(tile);
    }
    if (platforms.length === 0) root.appendChild(make("p", "boost-muted", "No boosts are on sale right now."));
    root.appendChild(grid);
    root.appendChild(rulesNote());
  };

  // ── services (one platform, or every platform when `platform` is null)
  // ── a platform's best sellers: one service per kind
  const showBestSellers = (platform: Platform, best: BestSeller[]) => {
    const root = screen(platform.label, showPlatforms, 1);
    root.appendChild(make("p", "boost-muted", "Our best seller for each type. Not sure? Pick one of these."));
    const list = make("div", "boost-list boost-best");
    list.setAttribute("role", "list");
    for (const pick of best) {
      const item = platform.services.find((service) => String(service.service) === String(pick.service));
      if (!item) continue;
      const row = make("button", "boost-service boost-best-row");
      row.type = "button";
      row.setAttribute("role", "listitem");
      const words = make("span", "boost-service-words");
      const kind = make("span", "boost-best-kind", pick.label);
      const badge = BADGES[pick.why];
      if (badge) kind.appendChild(make("span", `boost-badge-word ${pick.why}`, badge));
      words.appendChild(kind);
      words.appendChild(make("span", "boost-service-name", plainName(item.name)));
      words.appendChild(make("span", "boost-service-meta", `Minimum order ${count(item.min)}`));
      row.appendChild(words);
      const price = make("span", "boost-service-price");
      price.appendChild(make("s", "boost-price-was", peso(beforePrice(item.rate) ?? item.rate)));
      price.appendChild(make("strong", "boost-price-now", peso(item.rate)));
      price.appendChild(make("span", "boost-price-note", "per 1,000"));
      row.appendChild(price);
      row.classList.add("boost-has-strike");
      row.addEventListener("click", () => showOrder(item, platform, "", item.min));
      list.appendChild(row);
    }
    root.appendChild(list);
    const others = platform.count - best.length;
    root.appendChild(
      button(`View all other services (${count(others)})`, "btn secondary boost-view-all", () => showServices(platform, "", true), "list")
    );
    root.appendChild(rulesNote());
  };

  const showServices = (platform: Platform | null, search: string, showAll = false) => {
    // A platform opens on its best sellers (one per kind); the full list is one tap away.
    const best = platform?.best ?? [];
    if (platform && best.length > 0 && !showAll && !search) {
      showBestSellers(platform, best);
      return;
    }
    const back = platform && best.length > 0 && showAll ? () => showServices(platform, "") : showPlatforms;
    const root = screen(platform ? (showAll ? `All ${platform.label} services` : platform.label) : "All boosts", back, 1);
    const label = make("label", "boost-field");
    label.appendChild(make("span", "boost-label", "Search"));
    const input = make("input", "text-input") as HTMLInputElement;
    input.type = "search";
    input.placeholder = "e.g. followers, views, likes";
    input.value = search;
    label.appendChild(input);
    root.appendChild(label);
    const list = make("div", "boost-list");
    list.setAttribute("role", "list");
    root.appendChild(list);
    root.appendChild(rulesNote());

    const all = platform ? platform.services : platforms.flatMap((item) => item.services);
    const top = new Set((platform?.top ?? []).map(String));
    const ordered = [...all.filter((item) => top.has(String(item.service))), ...all.filter((item) => !top.has(String(item.service)))];

    const draw = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      const shown = ordered.filter((item) => {
        const hay = plainName(`${item.name} ${item.category ?? ""} ${item.desc ?? ""}`).toLowerCase();
        return words.every((word) => hay.includes(word));
      });
      list.replaceChildren();
      for (const item of shown.slice(0, SERVICE_ROWS)) {
        const row = make("button", "boost-service");
        row.type = "button";
        row.setAttribute("role", "listitem");
        const name = make("span", "boost-service-name", plainName(item.name));
        if (top.has(String(item.service))) name.appendChild(make("span", "boost-pick", "Top pick"));
        const words = make("span", "boost-service-words");
        words.appendChild(name);
        words.appendChild(make("span", "boost-service-meta", `Minimum order ${count(item.min)}`));
        if (item.desc) words.appendChild(make("span", "boost-service-desc", item.desc));
        row.appendChild(words);
        const price = make("span", "boost-service-price");
        price.appendChild(make("s", "boost-price-was", peso(beforePrice(item.rate) ?? item.rate)));
        price.appendChild(make("strong", "boost-price-now", peso(item.rate)));
        price.appendChild(make("span", "boost-price-note", "per 1,000"));
        row.appendChild(price);
        row.classList.add("boost-has-strike");
        row.addEventListener("click", () => showOrder(item, platform, "", item.min));
        list.appendChild(row);
      }
      if (shown.length === 0) list.appendChild(make("p", "boost-muted", "Nothing matches. Try other words."));
      else if (shown.length > SERVICE_ROWS) {
        list.appendChild(make("p", "boost-muted", `Showing ${SERVICE_ROWS} of ${count(shown.length)}. Type to narrow it down.`));
      }
    };
    input.addEventListener("input", draw);
    draw();
    input.focus({ preventScroll: true });
  };

  // ── link and amount
  const showOrder = (item: Service, from: Platform | null, link: string, quantity: number) => {
    const root = screen(plainName(item.name), () => showServices(from, ""), 2);
    const min = Math.max(1, Number(item.min) || 1);
    const max = Math.max(min, Number(item.max) || min);
    const step = min;

    const linkField = make("label", "boost-field");
    linkField.appendChild(make("span", "boost-label", "Link to boost"));
    const linkInput = make("input", "text-input") as HTMLInputElement;
    linkInput.type = "url";
    linkInput.placeholder = "Paste the post, video or profile link";
    linkInput.value = link;
    linkInput.autocomplete = "off";
    linkField.appendChild(linkInput);
    const linkProblem = make("span", "boost-error");
    linkProblem.setAttribute("role", "status");
    linkField.appendChild(linkProblem);
    root.appendChild(linkField);
    const preview = make("div", "boost-preview");
    preview.setAttribute("aria-live", "polite");
    preview.hidden = true;
    root.appendChild(preview);
    let previewTimer = 0;
    let previewAsked = 0;
    let previewFor = "";
    /** The page behind the link: its picture and title, like a chat link card. */
    const showPreview = () => {
      const url = linkInput.value.trim();
      if (url === previewFor) return;
      previewFor = url;
      window.clearTimeout(previewTimer);
      const ticket = ++previewAsked;
      if (!/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}\//i.test(url)) {
        preview.hidden = true;
        preview.replaceChildren();
        return;
      }
      previewTimer = window.setTimeout(async () => {
        preview.hidden = false;
        preview.className = "boost-preview loading";
        preview.replaceChildren(make("span", "boost-preview-wait", "Checking the link..."));
        const page = await api.linkPreview(/^https?:\/\//i.test(url) ? url.replace(/^http:/i, "https:") : `https://${url}`).catch(() => null);
        if (ticket !== previewAsked) return;
        if (!page) {
          preview.className = "boost-preview missing";
          const line = make("span", "boost-preview-wait");
          line.appendChild(icon("eye", 14));
          line.appendChild(document.createTextNode("No preview. Check that the post or profile is public; you can still order."));
          preview.replaceChildren(line);
          return;
        }
        preview.className = page.image ? "boost-preview" : "boost-preview no-image";
        const parts: HTMLElement[] = [];
        if (page.image) {
          const img = make("img", "boost-preview-img");
          img.alt = "";
          img.src = page.image;
          parts.push(img);
        }
        const caption = make("div", "boost-preview-caption");
        const words = make("div", "boost-preview-words");
        words.appendChild(make("span", "boost-preview-host", page.host));
        words.appendChild(make("span", "boost-preview-title", page.title));
        caption.appendChild(words);
        const live = make("span", "boost-preview-live");
        live.appendChild(make("span", "boost-preview-dot"));
        live.appendChild(document.createTextNode("Link found"));
        caption.appendChild(live);
        parts.push(caption);
        preview.replaceChildren(...parts);
      }, QUOTE_PAUSE_MS);
    };

    const qtyField = make("div", "boost-field");
    const qtyId = `boost-qty-${Math.random().toString(36).slice(2, 8)}`;
    const qtyLabel = make("label", "boost-label", `How many (${count(min)} to ${count(max)})`);
    qtyLabel.htmlFor = qtyId;
    qtyField.appendChild(qtyLabel);
    const stepper = make("div", "boost-stepper");
    const qtyInput = make("input", "text-input") as HTMLInputElement;
    qtyInput.id = qtyId;
    qtyInput.type = "number";
    qtyInput.inputMode = "numeric";
    qtyInput.min = String(min);
    qtyInput.max = String(max);
    qtyInput.step = "1";
    const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value) || min));
    qtyInput.value = String(clamp(quantity));
    const less = button("−", "btn secondary boost-step-btn", () => {
      qtyInput.value = String(clamp(Number(qtyInput.value) - step));
      changed();
    });
    less.setAttribute("aria-label", "Less");
    const more = button("+", "btn secondary boost-step-btn", () => {
      qtyInput.value = String(clamp(Number(qtyInput.value) + step));
      changed();
    });
    more.setAttribute("aria-label", "More");
    stepper.append(less, qtyInput, more);
    qtyField.appendChild(stepper);

    // Quantity on the left, the total and Review on the right, in one panel.
    const foot = make("div", "boost-order-foot");
    foot.appendChild(qtyField);
    const buy = make("div", "boost-order-buy");
    const price = make("div", "boost-price");
    price.setAttribute("role", "status");
    buy.appendChild(price);
    const next = button("Review", "btn primary boost-review-btn", () => {
      if (quote) showReview(item, from, quote);
    });
    buy.appendChild(next);
    foot.appendChild(buy);
    root.appendChild(foot);

    let quote: Quote | null = null;
    let timer = 0;
    let asked = 0;
    const changed = () => {
      quote = null;
      next.disabled = true;
      window.clearTimeout(timer);
      linkProblem.textContent = "";
      const qty = clamp(Number(qtyInput.value));
      price.replaceChildren(
        make("span", "boost-price-note", `Estimated total · ${count(qty)}`),
        pricePair(Math.ceil(((Number(item.rate) * qty) / 1000) * 100 - 1e-9) / 100)
      );
      if (!linkInput.value.trim()) return;
      timer = window.setTimeout(() => void check(), QUOTE_PAUSE_MS);
    };
    const check = async () => {
      const ticket = ++asked;
      price.replaceChildren(make("span", "boost-price-note", "Checking the price..."));
      const answer = await boosts({
        action: "quote",
        service: item.service,
        link: linkInput.value.trim(),
        quantity: clamp(Number(qtyInput.value))
      });
      if (ticket !== asked) return;
      if (answer.message) {
        linkProblem.textContent = answer.message;
        price.textContent = "";
        return;
      }
      quote = answer.data as Quote;
      showBalance(quote.balance_php);
      price.replaceChildren(make("span", "boost-price-note", `Total · ${count(quote.quantity)}`), pricePair(quote.amount_php));
      next.disabled = false;
    };
    linkInput.addEventListener("input", changed);
    linkInput.addEventListener("input", showPreview);
    qtyInput.addEventListener("input", changed);
    qtyInput.addEventListener("blur", () => {
      const fixed = String(clamp(Number(qtyInput.value)));
      if (qtyInput.value !== fixed) {
        qtyInput.value = fixed;
        changed();
      }
    });
    changed();
    showPreview();
    linkInput.focus({ preventScroll: true });
  };

  // ── review and pay
  const showReview = (item: Service, from: Platform | null, first: Quote) => {
    const root = screen("Review", () => showOrder(item, from, first.link, first.quantity), 3);
    // One id for this review: a double tap, a retry or a timeout replays the same order.
    const draftId = newDraftId();
    let quote = first;
    let busy = false;

    const facts = make("dl", "boost-facts");
    const fact = (term: string, value: string) => {
      facts.appendChild(make("dt", "", term));
      facts.appendChild(make("dd", "", value));
    };
    const message = make("p", "boost-error");
    message.setAttribute("role", "alert");
    const pay = make("button", "btn primary boost-pay");
    pay.type = "button";
    root.append(facts, message, pay);

    const draw = () => {
      facts.replaceChildren();
      fact("Boost", plainName(quote.name || item.name));
      fact("Link", quote.link);
      fact("How many", count(quote.quantity));
      const priceRow = make("dd", "boost-price-fact");
      const before = beforePrice(quote.amount_php);
      if (before !== null) priceRow.appendChild(make("s", "boost-price-was", peso(before)));
      const now = make("strong", "boost-price-now", peso(quote.amount_php));
      now.appendChild(make("span", "boost-price-save", `${DISCOUNT_PCT}% off`));
      priceRow.appendChild(now);
      facts.appendChild(make("dt", "", "Price"));
      facts.appendChild(priceRow);
      fact("Your Balance", peso(quote.balance_php));
      pay.textContent = quote.short_php > 0 ? `Top up ${peso(quote.short_php)}` : `Pay ${peso(quote.amount_php)} from Balance`;
      pay.disabled = busy;
    };
    draw();

    const requote = async () => {
      if (busy) return;
      const answer = await boosts({ action: "quote", service: item.service, link: quote.link, quantity: quote.quantity });
      if (busy || answer.message) return;
      quote = answer.data as Quote;
      showBalance(quote.balance_php);
      draw();
    };
    // Back from a top-up in the browser: the price and the Balance are read again.
    refreshStep = () => void requote();

    pay.addEventListener("click", async () => {
      if (busy) return;
      if (quote.short_php > 0) {
        openTopUp();
        return;
      }
      busy = true;
      message.textContent = "";
      pay.disabled = true;
      pay.textContent = "Paying...";
      const answer = await boosts({
        action: "place",
        draft_id: draftId,
        service: item.service,
        link: quote.link,
        quantity: quote.quantity,
        // The server refuses to charge more than this (the price shown).
        max_php: quote.amount_php
      });
      busy = false;
      if (answer.status === 409 && answer.data?.amount_php) {
        await requote();
        message.textContent = answer.message || "The price changed. Check it and tap Pay again.";
        return;
      }
      if (answer.status === 402) {
        quote = {
          ...quote,
          amount_php: Number(answer.data?.amount_php ?? quote.amount_php),
          balance_php: Number(answer.data?.balance_php ?? quote.balance_php),
          short_php: Number(answer.data?.short_php ?? quote.short_php)
        };
        showBalance(quote.balance_php);
        message.textContent = `You need ${peso(quote.short_php)} more.`;
        draw();
        return;
      }
      if (answer.message || !answer.data?.order) {
        message.textContent =
          answer.status === 0 || answer.status >= 500
            ? "That did not go through. Tap Pay again; you will not be charged twice."
            : answer.message || "Something went wrong. Your Balance is safe; try again.";
        draw();
        return;
      }
      showBalance(answer.data.balance_php);
      showDone(answer.data.order, answer.data.message);
    });
    pay.focus({ preventScroll: true });
  };

  // ── done
  const showDone = (order: any, note?: string) => {
    const status = String(order.status ?? "");
    const failed = status === "failed" || status === "cancelled";
    refreshStep = null;
    markStep(-1);

    // A receipt: outcome first, then what was bought, then what to do next.
    const done = make("div", `boost-done${failed ? " failed" : ""}`);
    const hero = make("div", "boost-done-hero");
    const mark = make("span", "boost-done-mark");
    mark.appendChild(icon(failed ? "x" : "check", 20));
    hero.appendChild(mark);
    const heroWords = make("div", "boost-done-words");
    heroWords.appendChild(make("h3", "boost-done-title", failed ? "Boost not placed" : "Order placed"));
    heroWords.appendChild(
      make(
        "p",
        "boost-done-sub",
        failed
          ? note || "This boost could not be placed. The money is back in your Balance."
          : "Your boost is on its way. Its status updates by itself in My boosts."
      )
    );
    hero.appendChild(heroWords);
    done.appendChild(hero);

    const receipt = make("dl", "boost-receipt");
    const line = (term: string, value: Node | string, className = "") => {
      const row = make("div", `boost-receipt-row ${className}`.trim());
      row.appendChild(make("dt", "", term));
      const dd = make("dd");
      if (typeof value === "string") dd.textContent = value;
      else dd.appendChild(value);
      row.appendChild(dd);
      receipt.appendChild(row);
    };
    if (order.service_title) line("Service", plainName(order.service_title), "service");
    if (order.link) {
      const link = make("span", "boost-receipt-link", String(order.link));
      link.title = String(order.link);
      line("Link", link);
    }
    if (order.quantity) line("Quantity", count(order.quantity));
    const idBox = make("span", "boost-receipt-id");
    idBox.appendChild(make("code", "", String(order.id ?? "")));
    const copy = button("", "boost-icon-btn", () => void copyText(String(order.id ?? "")), "copy");
    copy.setAttribute("aria-label", "Copy tracking ID");
    copy.title = "Copy tracking ID";
    idBox.appendChild(copy);
    line("Tracking ID", idBox);
    line("Status", statusPill(status));
    line(failed ? "Refunded" : "Paid", peso(order.amount_php), "total");
    done.appendChild(receipt);

    const actions = make("div", "boost-done-actions");
    actions.appendChild(button(failed ? "Try another boost" : "New boost", "btn secondary", showPlatforms, "plus"));
    actions.appendChild(button("Track in My boosts", "btn primary", openBoosting, "list"));
    done.appendChild(actions);
    body.replaceChildren(done);
  };

  // ── first load
  const load = async () => {
    body.replaceChildren(make("p", "boost-muted", "Loading boosts..."));
    const answer = await boosts({ action: "catalog" });
    if (answer.message) {
      problem(answer.message, () => void load());
      return;
    }
    platforms = Array.isArray(answer.data?.platforms) ? answer.data.platforms : [];
    showBalance(answer.data?.balance_php);

    if (start.again) {
      const platform = findPlatform(start.again.platform.toLowerCase()) ?? null;
      const item = (platform?.services ?? platforms.flatMap((p) => p.services)).find(
        (service) => service.name === start.again!.title
      );
      if (item) showOrder(item, platform, start.again.link, start.again.quantity);
      else showServices(platform, start.again.title);
      return;
    }
    const words = (start.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const platform = words.map(findPlatform).find(Boolean) ?? null;
    const rest = words.filter((word) => !platform || findPlatform(word) !== platform).join(" ");
    if (platform) showServices(platform, rest);
    else if (rest) showServices(null, rest);
    else showPlatforms();
  };
  void load();
}

// ── panels (Account menu) ──────────────────────────────────────────────────

/** A sheet over the app: Esc, the close button or a click outside closes it. */
function openSheet(heading: string, onClose: () => void): { body: HTMLElement; close: () => void } {
  const overlay = make("div", "modal-overlay");
  const modal = make("div", "modal boost-sheet");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", heading);
  const head = make("div", "modal-header");
  head.appendChild(make("h2", "", heading));
  const close = button("", "boost-close", () => finish());
  close.appendChild(icon("x", 16));
  close.setAttribute("aria-label", "Close");
  head.appendChild(close);
  const body = make("div", "boost-sheet-body");
  modal.append(head, body);
  overlay.appendChild(modal);

  let open = true;
  const finish = () => {
    if (!open) return;
    open = false;
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    onClose();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    // A dialog opened on top (e.g. "Report a problem") takes its own Esc.
    const overlays = document.querySelectorAll(".modal-overlay");
    if (overlays[overlays.length - 1] !== overlay) return;
    event.preventDefault();
    finish();
  };
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) finish();
  });
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(overlay);
  close.focus();
  return { body, close: finish };
}

function balanceBar(onNew?: () => void): { node: HTMLElement; set: (value: unknown) => void } {
  const node = make("div", "boost-balance-bar");
  const label = make("div", "boost-balance-label");
  label.appendChild(make("span", "boost-muted", "Balance"));
  const amount = make("strong", "boost-balance-big", "...");
  label.appendChild(amount);
  node.appendChild(label);
  const actions = make("div", "boost-actions");
  actions.appendChild(button("Top up", "btn primary", openTopUp, "plus"));
  if (onNew) actions.appendChild(button("New boost", "btn secondary", onNew, "zap"));
  node.appendChild(actions);
  return { node, set: (value) => (amount.textContent = peso(value)) };
}

const FILTERS: Array<[string, string]> = [
  ["all", "All"],
  ["active", "Active"],
  ["completed", "Completed"],
  ["refunded", "Refunded"],
  ["problem", "Problems"]
];
const PAGE = 20;
const AUTO_REFRESH_MS = 30_000;

/** Account menu > Boosting: summary, the order list, and one order's details. */
export function openBoostingPanel(actions: { newBoost: (start: ShopStart) => void }) {
  let closed = false;
  let timer = 0;
  const stopBack = whenBack(() => void refresh());
  const { body, close } = openSheet("Boosting", () => {
    closed = true;
    window.clearInterval(timer);
    stopBack();
  });
  const newBoost = (start: ShopStart) => {
    close();
    actions.newBoost(start);
  };

  const bar = balanceBar(() => newBoost({}));
  const tiles = make("div", "boost-summary");
  const chips = make("div", "boost-chips");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "Show");
  const searchLabel = make("label", "boost-field");
  searchLabel.appendChild(make("span", "boost-label", "Search by tracking ID or link"));
  const search = make("input", "text-input") as HTMLInputElement;
  search.type = "search";
  searchLabel.appendChild(search);
  const list = make("div", "boost-list");
  const more = button("Show more", "btn secondary", () => void loadOrders(true));
  const listView = make("div", "boost-list-view");
  listView.append(bar.node, tiles, chips, searchLabel, list, more);
  const detailView = make("div", "boost-detail");
  body.append(listView, detailView);
  detailView.hidden = true;

  let filter = "all";
  let rows: any[] = [];
  let openOrder: any = null;
  let searchTimer = 0;

  for (const [key, label] of FILTERS) {
    const chip = button(label, "boost-chip", () => {
      filter = key;
      for (const other of Array.from(chips.children)) other.setAttribute("aria-pressed", String(other === chip));
      void loadOrders(false);
    });
    chip.setAttribute("aria-pressed", String(key === filter));
    chips.appendChild(chip);
  }
  search.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void loadOrders(false), 350);
  });

  const loadSummary = async () => {
    const [summary, wallet] = await Promise.all([rpc("boost_summary"), rpc("wallet_summary")]);
    if (closed) return;
    if (wallet.data) bar.set(wallet.data.balance_php);
    const data = summary.data ?? {};
    tiles.replaceChildren();
    for (const [label, value] of [
      ["Active", count(data.active)],
      ["Completed this month", count(data.completed_month)],
      ["Spent this month", peso(data.spent_month_php)],
      ["Refunded this month", peso(data.refunded_month_php)]
    ]) {
      const tile = make("div", "boost-stat");
      tile.appendChild(make("strong", "", value));
      tile.appendChild(make("span", "boost-muted", label));
      tiles.appendChild(tile);
    }
  };

  const loadOrders = async (append: boolean) => {
    const answer = await rpc("boost_orders_list", {
      p_filter: filter,
      p_search: search.value.trim() || null,
      p_limit: PAGE,
      p_offset: append ? rows.length : 0
    });
    if (closed) return;
    if (answer.error) {
      list.replaceChildren(make("p", "boost-error", answer.error));
      more.hidden = true;
      return;
    }
    const page: any[] = Array.isArray(answer.data) ? answer.data : [];
    rows = append ? [...rows, ...page] : page;
    const total = Number(page[0]?.total ?? rows.length);
    list.replaceChildren();
    for (const order of rows) list.appendChild(orderRow(order));
    if (rows.length === 0) list.appendChild(make("p", "boost-muted", "No boosts here yet."));
    more.hidden = rows.length >= total || page.length < PAGE;
    syncTimer();
  };

  const orderRow = (order: any): HTMLElement => {
    const row = make("button", "boost-order");
    row.type = "button";
    const main = make("span", "boost-order-main");
    main.appendChild(make("span", "boost-service-name", plainName(order.service_title ?? "Boost")));
    main.appendChild(make("span", "boost-service-meta", `${count(order.quantity)} · ${order.link ?? ""}`));
    const bar = progressBar(order);
    if (bar) main.appendChild(bar);
    row.appendChild(main);
    const side = make("span", "boost-order-side");
    side.appendChild(statusPill(String(order.status ?? "")));
    side.appendChild(make("span", "boost-muted", `${peso(order.amount_php)} · ${when(order.created_at)}`));
    row.appendChild(side);
    row.addEventListener("click", () => showDetail(order));
    return row;
  };

  const showDetail = (order: any) => {
    openOrder = order;
    listView.hidden = true;
    detailView.hidden = false;
    detailView.replaceChildren();
    const back = button("All boosts", "boost-back", () => {
      openOrder = null;
      detailView.hidden = true;
      listView.hidden = false;
      void loadOrders(false);
    }, "chevron");
    detailView.appendChild(back);
    detailView.appendChild(make("h3", "boost-step-title", plainName(order.service_title ?? "Boost")));

    const status = String(order.status ?? "");
    const head = make("div", "boost-detail-status");
    head.appendChild(statusPill(status));
    const bigBar = progressBar(order, true);
    if (bigBar) head.appendChild(bigBar);
    detailView.appendChild(head);
    const refunded = status === "cancelled" || status === "failed";
    const steps: Array<[string, boolean]> = [
      ["Paid", true],
      ["Sent", status !== "placing"],
      ["In progress", status === "processing" || status === "completed"],
      [refunded ? "Refunded to your Balance" : "Completed", status === "completed" || refunded]
    ];
    const timeline = make("ol", "boost-timeline");
    for (const [label, done] of steps) {
      const step = make("li", done ? "done" : "", label);
      timeline.appendChild(step);
    }
    detailView.appendChild(timeline);

    const facts = make("dl", "boost-facts");
    const fact = (term: string, value: string | HTMLElement) => {
      facts.appendChild(make("dt", "", term));
      const dd = make("dd");
      if (typeof value === "string") dd.textContent = value;
      else dd.appendChild(value);
      facts.appendChild(dd);
    };
    const idCell = make("span", "boost-id");
    idCell.appendChild(make("code", "", order.id));
    idCell.appendChild(button("Copy", "btn secondary boost-small", () => void copyText(order.id), "copy"));
    fact("Tracking ID", idCell);
    fact("Status", STATUS_WORDS[status] ?? status);
    fact("Link", order.link ?? "");
    fact("How many", count(order.quantity));
    const known = progressOf(order);
    if (known && known.pct < 100) fact("Still to deliver", count(known.left));
    if (order.start_count !== null && order.start_count !== undefined) fact("Count when it started", count(order.start_count));
    fact("Paid", peso(order.amount_php));
    if (Number(order.refunded_php) > 0) fact("Refunded", peso(order.refunded_php));
    fact("Ordered", when(order.created_at));
    fact("Last update", when(order.updated_at));
    if (order.problem_note) fact("Your report", `${order.problem_note} (${when(order.problem_at)})`);
    detailView.appendChild(facts);

    const row = make("div", "boost-actions");
    const refreshBtn = button("Refresh", "btn secondary", () => void track(refreshBtn), "refresh");
    row.appendChild(refreshBtn);
    row.appendChild(button("Report a problem", "btn secondary", () => void report(order), "bug"));
    row.appendChild(
      button("Order again", "btn secondary", () =>
        newBoost({
          again: {
            platform: String(order.platform ?? ""),
            title: String(order.service_title ?? ""),
            link: String(order.link ?? ""),
            quantity: Number(order.quantity) || 0
          }
        }), "rewind")
    );
    detailView.appendChild(row);
    back.focus({ preventScroll: true });
    syncTimer();
  };

  const track = async (trigger?: HTMLButtonElement) => {
    if (!openOrder) return;
    if (trigger) trigger.disabled = true;
    const answer = await boosts({ action: "track", order_id: openOrder.id });
    if (trigger) trigger.disabled = false;
    if (closed || !openOrder) return;
    if (answer.message) {
      if (trigger) showToast(answer.message, true);
      return;
    }
    if (answer.data?.order) showDetail(answer.data.order);
  };

  const report = async (order: any) => {
    const note = await askText({
      title: "Report a problem",
      message: "Tell us what is wrong with this boost. We reply by email.",
      value: "",
      confirmLabel: "Send",
      validate: async (value) => (value.trim() ? null : "Write a few words first.")
    });
    if (!note) return;
    const answer = await rpc("boost_report_problem", { p_order_id: order.id, p_note: note });
    if (answer.error) {
      showToast(answer.error, true);
      return;
    }
    showToast("Thanks - we got your report.");
    if (!closed && openOrder?.id === order.id) showDetail({ ...order, problem_note: note, problem_at: new Date().toISOString() });
  };

  /** Every 30 s while something is still moving; the server checks at most once a minute. */
  const syncTimer = () => {
    window.clearInterval(timer);
    const moving = openOrder ? ACTIVE.has(openOrder.status) : rows.some((order) => ACTIVE.has(order.status));
    if (!moving || closed) return;
    timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refresh();
    }, AUTO_REFRESH_MS);
  };

  const refresh = async () => {
    if (closed) return;
    if (openOrder) await track();
    else await Promise.all([loadSummary(), loadOrders(false)]);
  };

  void loadSummary();
  void loadOrders(false);
}

/** Account menu > Balance: the Balance, top up, the daily boost limit, history and rules. */
export function openBalancePanel() {
  let closed = false;
  const stopBack = whenBack(() => void loadAll());
  const { body } = openSheet("Balance", () => {
    closed = true;
    stopBack();
  });

  const bar = balanceBar();
  const pending = make("p", "boost-muted");

  const limitBox = make("div", "boost-limit");
  const limitLabel = make("label", "boost-field");
  limitLabel.appendChild(make("span", "boost-label", "Spend at most this much on boosts per day (₱). Leave empty for no limit."));
  const limitRow = make("div", "boost-limit-row");
  const limitInput = make("input", "text-input") as HTMLInputElement;
  limitInput.type = "number";
  limitInput.min = "0";
  limitInput.step = "1";
  limitInput.inputMode = "decimal";
  limitRow.appendChild(limitInput);
  const save = button("Save", "btn secondary", () => void saveLimit());
  limitRow.appendChild(save);
  limitLabel.appendChild(limitRow);
  const spent = make("span", "boost-muted");
  limitBox.append(limitLabel, spent);

  const historyHead = make("h3", "boost-step-title", "History");
  const history = make("div", "boost-history");
  const older = button("Show older", "btn secondary", () => void loadHistory(true));
  older.hidden = true;

  const rules = make("div", "boost-rules");
  rules.appendChild(make("h3", "boost-step-title", "Balance rules"));
  const ruleList = make("ul");
  for (const line of [
    "Use it for HORMACHUELOS services only.",
    "It cannot be withdrawn or sent to someone else.",
    "If a boost fails or is cancelled, the money goes back to your Balance.",
    "It does not expire."
  ]) {
    ruleList.appendChild(make("li", "", line));
  }
  rules.appendChild(ruleList);
  body.append(bar.node, pending, limitBox, historyHead, history, older, rules);

  let lastId: number | null = null;

  const loadSummary = async () => {
    const answer = await rpc("wallet_summary");
    if (closed || !answer.data) return;
    const data = answer.data;
    bar.set(data.balance_php);
    if (document.activeElement !== limitInput) {
      limitInput.value = data.boost_daily_limit_php == null ? "" : String(data.boost_daily_limit_php);
    }
    spent.textContent = `Spent on boosts today: ${peso(data.boost_spent_today_php)}`;
    const waiting: any[] = Array.isArray(data.pending_topups) ? data.pending_topups : [];
    pending.textContent = waiting.length
      ? `Waiting for payment: ${waiting.map((topup) => peso(topup.amount_php)).join(", ")}`
      : "";
    pending.hidden = waiting.length === 0;
  };

  const saveLimit = async () => {
    const raw = limitInput.value.trim();
    const value = raw === "" ? null : Number(raw);
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      showToast("Type an amount, or leave it empty for no limit.", true);
      return;
    }
    save.disabled = true;
    const answer = await rpc("wallet_set_boost_limit", { p_limit_php: value });
    save.disabled = false;
    if (answer.error) {
      showToast(answer.error, true);
      return;
    }
    showToast(value === null ? "No daily limit" : `Daily limit: ${peso(answer.data?.boost_daily_limit_php ?? value)}`);
  };

  const loadHistory = async (append: boolean) => {
    const answer = await rpc("wallet_history", { p_limit: PAGE, p_before: append ? lastId : null });
    if (closed) return;
    if (answer.error) {
      history.replaceChildren(make("p", "boost-error", answer.error));
      return;
    }
    const page: any[] = Array.isArray(answer.data) ? answer.data : [];
    if (!append) history.replaceChildren();
    for (const entry of page) {
      const row = make("div", "boost-entry");
      const main = make("span", "boost-order-main");
      main.appendChild(make("span", "boost-service-name", KIND_WORDS[entry.kind] ?? entry.kind));
      main.appendChild(make("span", "boost-service-meta", [when(entry.created_at), entry.note || entry.ref].filter(Boolean).join(" · ")));
      row.appendChild(main);
      const side = make("span", "boost-order-side");
      const amount = Number(entry.amount_php) || 0;
      side.appendChild(make("strong", amount >= 0 ? "boost-plus" : "", `${amount >= 0 ? "+" : "−"}${peso(Math.abs(amount))}`));
      side.appendChild(make("span", "boost-muted", `Balance ${peso(entry.balance_after)}`));
      row.appendChild(side);
      history.appendChild(row);
    }
    if (!append && page.length === 0) history.appendChild(make("p", "boost-muted", "Nothing yet. Top up to start."));
    if (page.length) lastId = Number(page[page.length - 1].id);
    older.hidden = page.length < PAGE;
  };

  const loadAll = async () => {
    await Promise.all([loadSummary(), loadHistory(false)]);
  };
  void loadAll();
}
