import { icon } from "./icons";
import { providerMark } from "./provider-logos";
import { heavyUsageWarning, planLock } from "./models";
import { confirmAction } from "./confirm";
import { levelFor } from "./usage";
import { api } from "../ipc";
import { freeHourRunning, type FreeHaiku } from "../cloud";
import {
  DEFAULT_EFFORT,
  DEFAULT_PROVIDER,
  isFreeModel,
  capEffortFor,
  codeModelOptions,
  effortIndexFor,
  effortLevelsFor,
  isFastAlias,
  sellsFusion,
  carbonPromoRunning,
  carbonPromoHint,
  CARBON_MODEL,
  CARBON_PROMO_ENDS,
  CARBON_PROMO_LABEL,
  displayCut,
  EVERYDAY_CUT,
  serverPriceCard,
  priceRows,
  priceFree,
  priceLabel,
  FUSION_SWITCH_HINT,
  FUSION_SWITCH_LABEL,
  oneRowPerModel,
  connectedLoaded,
  findModelOption,
  HOUSE_PROVIDER,
  isOwnKeyProvider,
  isUncensoredModel,
  providerDefinition,
  selectionKey,
  type EffortLevel,
  type ModelOption,
  type ModelSelection
} from "./models";
import { showToast } from "./toast";
import { connectProvider } from "./connect-registry";

/** The chip and group for rows on the user's own keys. */
const OWN_GROUP = "\u0000own";
/** The group for a shelf name with no known maker. */
const OTHER_GROUP = "\u0000other";
/**
 * The group every uncensored name sits in, whatever maker it is sold under.
 * A shelf row that is one of `UNCENSORED_MODELS` is filed here instead of under
 * its company, so the menu says what the name is (no refusal overlay) rather
 * than grouping it with the family it borrows its label from.
 */
const UNCENSORED_GROUP = "Uncensored";

/**
 * The uncensored group's own mark: the hooded face. It is drawn as a mask in
 * the text colour (see .uncensored-mark in app.css), so the same file reads on
 * a light shelf and a dark one. Not a maker, so it carries no maker's colour.
 */
function uncensoredMark(): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "uncensored-mark";
  return mark;
}

/** Where the generation model picked under "Image & video" is kept. */
const STUDIO_PICK_KEY = "studioModel";

function savedStudioPick(): string | null {
  try {
    return localStorage.getItem(STUDIO_PICK_KEY);
  } catch {
    return null;
  }
}

/** Where a free account passes the one-time human check that unlocks Haiku. */
const FREE_HAIKU_VERIFY_URL = "https://hormachuelos.com/account.html";

/** The day's free amount as the row states it: "1h/day", "2.5h/day", "30m/day". */
function freeDaily(allowanceMs: number): string {
  const hours = allowanceMs / 3_600_000;
  return hours >= 1 ? `${Math.round(hours * 10) / 10}h/day` : `${Math.round(allowanceMs / 60_000)}m/day`;
}

/**
 * Time left, rounded down so the first reply of the day already moves the
 * caption (rounded up, 53 seconds used of 3 hours still read "3h"). Under a
 * minute reads "<1m", so a run that can still go never reads "0m".
 */
function freeLeft(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes === 0 && ms > 0) return "<1m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** The line under the Haiku row: time left, or why there is none right now. */
function freeCaption(state: FreeHaiku): string {
  const back = state.resetsAt
    ? new Date(state.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "midnight";
  switch (state.reason) {
    case "minutes":
      return `Used up · back at ${back}`;
    case "global":
      return `Paused today · back at ${back}`;
    case "verify":
      return "Verify once to unlock";
    case "email":
      return "Needs a real email";
    default:
      if (freeHourRunning(state)) {
        const hour = `${freeLeft((state.sessionEndsAt ?? 0) - Date.now())} left in this hour`;
        return state.sessionsLeft > 0 ? `${hour} · ${state.sessionsLeft} more today` : hour;
      }
      return `${freeLeft(state.remainingMs)} left today`;
  }
}

/** Hours are left today but none runs: the row offers Start. False on a
 *  server before free hours (sessionMs 0), whose time needed no Start. */
function freeHourStartable(state: FreeHaiku): boolean {
  return state.reason === null && state.sessionMs > 0 && !freeHourRunning(state);
}

/**
 * Picking Max or Ultra: the row flashes and sparks fly out of it (looks in
 * app.css, off under reduced motion). Ultra's burst is the hotter one: more
 * sparks, thrown further.
 */
function maxBurst(row: HTMLElement, level: "max" | "ultra" = "max") {
  row.removeAttribute("data-max-burst");
  void row.offsetWidth; // restart the one-shot when the level is picked again
  row.setAttribute("data-max-burst", level);
  window.setTimeout(() => row.removeAttribute("data-max-burst"), 1000);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const count = level === "ultra" ? 16 : 10;
  const reach = level === "ultra" ? 1.5 : 1;
  for (let i = 0; i < count; i++) {
    const spark = document.createElement("span");
    spark.className = "max-spark";
    const angle = (i / count) * Math.PI * 2;
    spark.style.setProperty("--dx", `${Math.cos(angle) * 46 * reach}px`);
    spark.style.setProperty("--dy", `${Math.sin(angle) * 22 * reach}px`);
    row.appendChild(spark);
    spark.addEventListener("animationend", () => spark.remove());
  }
}

/** Fast switched on: one streak of light runs across its switch (app.css). */
function fastBurst(button: HTMLElement) {
  button.removeAttribute("data-fast-burst");
  void button.offsetWidth; // restart the one-shot
  button.setAttribute("data-fast-burst", "");
  window.setTimeout(() => button.removeAttribute("data-fast-burst"), 700);
}

/** The rail's Favourites filter, and where the starred names are kept (per machine). */
const FAV_GROUP = "__favourites__";
const FAVOURITES_KEY = "hm.modelFavorites";

function loadFavourites(): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVOURITES_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

function saveFavourites(keys: Set<string>): void {
  try {
    localStorage.setItem(FAVOURITES_KEY, JSON.stringify([...keys]));
  } catch {
    // Blocked storage: the stars hold until the menu closes.
  }
}

export class ModelPicker {
  node: HTMLButtonElement;
  private markEl: HTMLElement;
  private labelEl: HTMLElement;
  private menu: HTMLElement | null = null;
  private selection: ModelSelection;
  /** Stored reasoning effort: a ladder id, folded to the wire when sent. */
  private effort: string = DEFAULT_EFFORT;
  /** The open menu's effort card: its value badge, rail parts, stop dots and labels. */
  private effortCardEl: HTMLElement | null = null;
  private effortValueEl: HTMLElement | null = null;
  private effortFillEl: HTMLElement | null = null;
  private effortThumbEl: HTMLElement | null = null;
  private effortSliderEl: HTMLElement | null = null;
  private effortStopEls: HTMLElement[] = [];
  private effortTickEls: HTMLElement[] = [];
  /** The open menu's level list (the Split look draws levels as rows, not a rail). */
  private effortOptionEls: HTMLElement[] = [];
  /** Set by main.ts so picking a level can persist it. */
  onEffortChange: ((level: string) => void | Promise<void>) | null = null;
  /** Fast mode: on the one name sold with it, a faster delivery at 2× rate.
   *  Stored app-wide, so it survives switching chats. */
  private fast = false;
  /** The open menu's Speed row: hidden unless the picked name sells fast mode. */
  private speedEl: HTMLElement | null = null;
  /** The Split look's Standard | Fast control in the menu's bottom bar. */
  private speedSegEl: HTMLElement | null = null;
  /** One fast-mode save at a time: a second click waits for the first. */
  private fastBusy = false;
  /** Set by main.ts so flipping the switch can persist the choice. */
  onFastChange: ((on: boolean) => void | Promise<void>) | null = null;
  private fusion = false;
  /** The Fusion switch drawn on the two rows that sell it, so it sits beside
   *  the name instead of in the side column. */
  private fusionRowEls: HTMLElement[] = [];
  /** One Fusion save at a time. */
  private fusionBusy = false;
  /** Set by main.ts so flipping the switch can persist the choice. */
  onFusionChange: ((on: boolean) => void | Promise<void>) | null = null;
  /** Set by main.ts for the old Session mode row, which left the menu on 16 Nov 2026
   *  (the mode pill beside the picker does the same job); unread until main.ts drops it. */
  sessionMode: (() => { label: string; hint: string }) | null = null;
  /** Set by main.ts for that row too; unread. */
  onOpenMode: (() => void) | null = null;
  private disabled = false;
  /** Admin-granted provider/model lists; null means "no restriction". */
  private accessProviders: string[] | null = null;
  private accessModels: string[] | null = null;
  /** Today's free Haiku time; null (or not enabled) means no Free UI at all. */
  private freeHaiku: FreeHaiku | null = null;
  /** The open menu's free rows: each one's chip and amount, and the timer under it. */
  private freeRows: Array<{ chip: HTMLElement; amount: HTMLElement; meter: HTMLElement }> = [];
  /** Re-places the open menu when the timer appearing changes its height. */
  private placeMenu: (() => void) | null = null;
  /** Set by main.ts: an opening menu is the moment the timer should be fresh. */
  onMenuOpen: (() => void) | null = null;
  /** The free row's Start button: main.ts starts the account's next free hour. */
  onStartFreeHour: (() => void) | null = null;
  /** Set by main.ts: the menu's "Connect a provider" entry opens the screen. */
  onConnect: (() => void) | null = null;
  private onChange: (selection: ModelSelection) => void | Promise<void>;
  /** The shared accounts' image and video models, read each time the menu opens. */
  private studioModels: Array<{ id: string; name: string; kind: string; label: string }> = [];
  /** The one picked for generate_image / generate_video; null: the account's default. */
  private studioPick: string | null = savedStudioPick();

  constructor(onChange: (selection: ModelSelection) => void | Promise<void>) {
    this.onChange = onChange;
    void api.pickStudioModel(this.studioPick).catch(() => {});
    const fallback = providerDefinition(DEFAULT_PROVIDER);
    this.selection = {
      provider: DEFAULT_PROVIDER,
      model: fallback?.defaultModel ?? ""
    };

    this.node = document.createElement("button");
    this.node.type = "button";
    this.node.className = "model-pill";
    this.node.setAttribute("aria-haspopup", "menu");
    this.markEl = document.createElement("span");
    this.markEl.className = "model-pill-mark";
    this.node.appendChild(this.markEl);
    this.labelEl = document.createElement("span");
    this.labelEl.className = "model-pill-name";
    this.node.appendChild(this.labelEl);
    const chevron = icon("chevron", 12);
    chevron.classList.add("model-pill-chevron");
    this.node.appendChild(chevron);

    this.node.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleMenu();
    });
    this.renderLabel();
  }

  setSelection(selection: ModelSelection) {
    this.selection = { provider: selection.provider, model: selection.model };
    // A name capped below Max shows its own top instead of a stored Max.
    this.effort = capEffortFor(this.selection.model, this.effort);
    if (!isFastAlias(this.selection.model)) this.fast = false;
    // Fusion is kept across a pick: it acts only on the names that sell it,
    // and another chat may still be on one of them.
    this.paintSpeed();
    this.paintFusion();
    this.renderLabel();
  }

  /** The stored fast setting; main.ts restores it after a load or a save. */
  setFast(on: boolean) {
    this.fast = on && isFastAlias(this.selection.model);
    this.paintSpeed();
    this.renderLabel();
  }

  get isFast(): boolean {
    return this.fast;
  }

  /** The stored Fusion setting; main.ts restores it after a load or a save. */
  setFusion(on: boolean) {
    this.fusion = on;
    this.paintFusion();
    this.renderLabel();
  }

  /** Fusion as the screen shows it: on, and the pick is a name that sells it. */
  get isFusion(): boolean {
    return this.fusion && sellsFusion(this.selection.model);
  }

  /** Repaint the Fusion switch on its rows and the thinking list it takes over. */
  private paintFusion() {
    const sold = sellsFusion(this.selection.model);
    const on = this.fusion && sold;
    // Both names that sell it carry a switch, so every one has to agree.
    for (const toggle of this.fusionRowEls) {
      toggle.classList.toggle("on", on);
      toggle.setAttribute("aria-checked", String(on));
    }
    // Fusion sets the depth itself, so the effort card swaps its rail for one
    // "Automated" value rather than dimming a slider that no longer means
    // anything. The dock is rebuilt, since the card's parts change.
    const menu = this.menu;
    if (menu) {
      const dock = menu.querySelector(".model-menu-dock");
      const wasFused = !!dock?.querySelector(".effort-card.automated");
      if (dock && wasFused !== on) dock.replaceWith(this.buildDock());
    }
  }

  /** Flip Fusion on the picked name. */
  private async toggleFusion(next: boolean) {
    if (this.fusionBusy) return;
    this.fusionBusy = true;
    try {
      this.fusion = next && sellsFusion(this.selection.model);
      this.paintFusion();
      this.renderLabel();
      await this.onFusionChange?.(this.fusion);
    } finally {
      this.fusionBusy = false;
    }
  }

  /**
   * A switch on a row: the row's own name becomes the pick first, because the
   * switch is sold per name and Fusion only exists on the name in use. Without
   * this, a switch on a row that is not the current pick set the flag against
   * the other model, which refused it and left the switch off.
   */
  private async toggleFusionOnRow(next: boolean, item: ModelOption) {
    if (this.fusionBusy) return;
    const row = selectionKey({ provider: item.provider, model: item.model });
    if (row !== selectionKey(this.selection)) {
      await this.pick({ provider: item.provider, model: item.model }, item.label, Boolean(item.planOnly));
      // A cancelled or failed pick leaves the old name: never flip it there.
      if (row !== selectionKey(this.selection)) return;
    }
    await this.toggleFusion(next);
  }

  /** Repaint the open menu's Fast switch without rebuilding the menu around it. */
  private paintSpeed() {
    const row = this.speedEl;
    if (!row) return;
    const sold = isFastAlias(this.selection.model);
    row.hidden = !sold;
    const on = this.fast && sold;
    row.classList.toggle("on", on);
    row.setAttribute("aria-checked", String(on));
    const toggle = row.querySelector<HTMLElement>(".model-menu-switch");
    toggle?.classList.toggle("on", on);
    const seg = this.speedSegEl;
    if (seg) {
      seg.classList.toggle("unsold", !sold);
      const [standard, fast] = Array.from(seg.querySelectorAll<HTMLButtonElement>("button"));
      standard?.setAttribute("aria-checked", String(!on));
      fast?.setAttribute("aria-checked", String(on));
      if (fast) {
        fast.disabled = !sold;
        fast.title = sold ? "Fast mode: up to 65 tok/s, billed at 2× usage" : "This model has no Fast mode";
      }
    }
  }

  /** Flip fast mode on the picked model. */
  private async toggleFast(next: boolean) {
    if (this.fastBusy) return;
    this.fastBusy = true;
    try {
      this.fast = next && isFastAlias(this.selection.model);
      this.paintSpeed();
      if (this.fast && this.speedEl) fastBurst(this.speedEl);
      this.renderLabel();
      await this.onFastChange?.(this.fast);
    } finally {
      this.fastBusy = false;
    }
  }

  /**
   * The account's provider/model access, granted by the admin dashboard.
   * Null (or empty) lists mean no restriction; otherwise the menu only
   * offers what the admin allowed, and a blocked selection is replaced.
   */
  setAccess(providers: string[] | null, models: string[] | null) {
    this.accessProviders = providers && providers.length > 0 ? providers : null;
    this.accessModels = models && models.length > 0 ? models : null;
    const allowed = this.allowedOptions();
    const currentStillAllowed = allowed.some(
      (item) =>
        item.provider === this.selection.provider && item.model === this.selection.model
    );
    // A pick on the user's own key waits for the connected list before it is
    // judged: at start the keys have not been read yet.
    const ownPickPending =
      !connectedLoaded() &&
      this.selection.provider !== HOUSE_PROVIDER &&
      connectProvider(this.selection.provider) !== undefined;
    if (!currentStillAllowed && !ownPickPending && allowed.length > 0) {
      void this.select({ provider: allowed[0].provider, model: allowed[0].model });
    }
    // An open menu was built from the old access; rebuild it next time.
    this.closeMenu();
  }

  /** The connected providers changed: re-judge the pick against the new rows. */
  refreshConnected() {
    this.setAccess(this.accessProviders, this.accessModels);
    this.renderLabel();
  }

  /** The account's free Haiku day, read by main.ts; repaints pill and menu. */
  setFreeHaiku(state: FreeHaiku | null) {
    this.freeHaiku = state;
    this.renderLabel();
    this.paintFreeHaiku();
  }

  /** True while the timer is on screen, so main.ts keeps it ticking. */
  get followsFreeHaiku(): boolean {
    return this.menu !== null || isFreeModel(this.selection.model);
  }

  private allowedOptions(): ModelOption[] {
    return this.withPlanNotes(codeModelOptions(this.accessProviders, this.accessModels));
  }

  private menuOptions(): ModelOption[] {
    return oneRowPerModel(this.allowedOptions(), this.selection);
  }

  /** The shelf text of a plan-gated name, applied to every row carrying it. */
  private withPlanNotes(options: ModelOption[]): ModelOption[] {
    // A plan that carries the name shows no note at all; others see the lock.
    return options.map((option) => ({ ...option, planOnly: planLock(option.model, option.planOnly) }));
  }

  /**
   * The stored level: one global choice, named by whichever ladder the
   * selected model shows (GPT-6 Astra's six tiers, the provider's four
   * everywhere else).
   */
  setEffort(value: string) {
    // Fusion owns the thinking while it is on: a stored level is remembered but
    // not applied, and the ladder is shown locked.
    if (this.fusion && sellsFusion(this.selection.model)) {
      this.renderEffort();
      return;
    }
    this.effort = capEffortFor(this.selection.model, value);
    this.renderEffort();
  }

  /** The ladder the selected model shows: six tiers on the house model. */
  private effortLevels(): EffortLevel[] {
    return effortLevelsFor(this.selection);
  }

  get currentEffort(): string {
    return this.effort;
  }

  setDisabled(disabled: boolean) {
    this.disabled = disabled;
    this.node.disabled = disabled;
    this.node.classList.toggle("busy", disabled);
    if (disabled) this.closeMenu();
  }

  /** Problems surface as a toast; the pill has no room for an error line. */
  setError(message: string) {
    showToast(message, true);
  }

  clearError() {
    /* nothing to clear: messages are transient toasts */
  }

  private renderLabel() {
    const match = findModelOption(this.selection.provider, this.selection.model);
    this.labelEl.textContent = match?.label ?? this.selection.model;
    // On the fast name the pill wears the price of the switch, so the chat
    // itself says what the next reply costs.
    // The badge sits beside the name, not in it, so a long name that trims
    // with an ellipsis never trims the price away with it.
    const fastOn = this.fast && isFastAlias(this.selection.model);
    this.node.classList.toggle("fast", fastOn);
    this.node.querySelector(".model-pill-fast")?.remove();
    if (fastOn) {
      const badge = document.createElement("span");
      badge.className = "model-pill-fast";
      badge.append(icon("zap", 10), document.createTextNode("Fast 2×"));
      this.labelEl.after(badge);
    }
    // Fusion wears its own badge while it is on, so the chat says the reply
    // was handed over and billed lower rather than at the name's full price.
    const fusionOn = this.fusion && sellsFusion(this.selection.model);
    this.node.classList.toggle("fusion", fusionOn);
    this.node.querySelector(".model-pill-fusion")?.remove();
    if (fusionOn) {
      const badge = document.createElement("span");
      badge.className = "model-pill-fusion";
      badge.append(icon("zap", 10), document.createTextNode("Fusion"));
      this.labelEl.after(badge);
    }
    // Gemini 4 Carbon wears its launch offer only while it is running: once
    // the 16th comes round the chip goes, because the database has put the
    // name back on the shipped 3x and the words would no longer be true.
    const carbonOn = this.selection.model === CARBON_MODEL && carbonPromoRunning();
    this.node.classList.toggle("carbon", carbonOn);
    this.node.querySelector(".model-pill-carbon")?.remove();
    if (carbonOn) {
      const badge = document.createElement("span");
      badge.className = "model-pill-carbon";
      badge.append(icon("zap", 10), document.createTextNode(CARBON_PROMO_LABEL));
      badge.title = carbonPromoHint();
      this.labelEl.after(badge);
    }
    // Free Haiku wears its chip and the time left only while that time is
    // running: once it is spent the run is not free, and the menu says why.
    const free = isFreeModel(this.selection.model) && this.freeHaiku?.enabled ? this.freeHaiku : null;
    if (free?.reason === null) {
      const chip = document.createElement("span");
      chip.className = "model-pill-free";
      chip.textContent = "Free";
      const left = document.createElement("span");
      left.className = "model-pill-free-left";
      // A running hour shows its own rest; one waiting for Start says so.
      left.textContent = freeHourRunning(free)
        ? freeLeft((free.sessionEndsAt ?? 0) - Date.now())
        : freeHourStartable(free)
          ? "ready"
          : freeLeft(free.remainingMs);
      this.labelEl.append(chip, left);
    }
    // A row on the user's own key says so on the pill: that bill is theirs, and
    // a shelf name from the same maker (which wears no chip) is the plan's.
    const ownKey = isOwnKeyProvider(this.selection.provider) ? (match?.providerLabel ?? this.selection.provider) : null;
    if (ownKey) {
      const chip = document.createElement("span");
      chip.className = "model-pill-own";
      chip.textContent = "Your key";
      this.labelEl.append(chip);
    }
    // The pill wears the picked model's company mark - the same logo its menu
    // row leads with; a name with no known maker keeps the bolt.
    const mark = providerMark(match?.company);
    this.markEl.innerHTML = "";
    if (mark) {
      this.markEl.innerHTML = mark;
    } else {
      this.markEl.appendChild(icon("zap", 14));
    }
    const contextNote = match ? ` · ${match.context} context` : "";
    const makerNote = match?.company ? ` from ${match.company}` : "";
    const fastNote =
      this.fast && isFastAlias(this.selection.model)
        ? " · fast mode on, billed at 2× usage"
        : "";
    const freeNote = free ? ` · Free: ${freeCaption(free)}` : "";
    const ownNote = ownKey ? ` · on your ${ownKey} key, billed by ${ownKey} - not your plan` : "";
    const carbonNote = carbonOn ? ` · ${carbonPromoHint()}` : "";
    this.node.title = `${match?.label ?? this.selection.model}${makerNote}${contextNote}${fastNote}${freeNote}${ownNote}${carbonNote}`;
  }

  private onDocumentPointerDown = (event: MouseEvent) => {
    if (!this.menu) return;
    const target = event.target as Node;
    // Clicks on the pill are handled by its own click listener so that a second
    // click toggles the menu instead of closing and immediately reopening it.
    if (this.menu.contains(target) || this.node.contains(target)) return;
    // Answering a question the menu asked (the heavy-model warning) is not a
    // click away: the menu stays open to show the new pick, or the old one.
    if (target instanceof Element && target.closest(".ask-overlay")) return;
    this.closeMenu();
  };

  private onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      this.closeMenu();
      return;
    }
    // Ctrl+1 to Ctrl+9 pick the row wearing that number, as the rows say.
    if (!event.ctrlKey || event.altKey || event.metaKey || !/^[1-9]$/.test(event.key)) return;
    const row = this.menu?.querySelector<HTMLButtonElement>(`.model-menu-item[data-key="${event.key}"]`);
    if (!row) return;
    event.preventDefault();
    row.click();
  };

  private closeMenu() {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = null;
    this.effortCardEl = null;
    this.effortValueEl = null;
    this.effortFillEl = null;
    this.effortThumbEl = null;
    this.effortSliderEl = null;
    this.effortStopEls = [];
    this.effortTickEls = [];
    this.effortOptionEls = [];
    this.speedEl = null;
    this.speedSegEl = null;
    this.fusionRowEls = [];
    this.freeRows = [];
    this.placeMenu = null;
    this.node.classList.remove("open");
    document.removeEventListener("mousedown", this.onDocumentPointerDown, true);
    document.removeEventListener("keydown", this.onDocumentKeyDown, true);
  }

  /** Open the menu, as /model and a bare /effort do; an open one stays open. */
  openMenu() {
    if (!this.menu) this.toggleMenu();
  }

  /**
   * Show the menu as it looks now: a fresh one, so a picker style just picked
   * (Appearance) is drawn in its own layout. Nothing happens while the pill is
   * off screen (Settings over the chat, the Chat side's own menu).
   */
  previewMenu() {
    if (!this.node.isConnected || this.node.offsetParent === null) return;
    this.closeMenu();
    this.toggleMenu();
  }

  private toggleMenu() {
    if (this.menu) {
      this.closeMenu();
      return;
    }
    if (this.disabled) return;

    const menu = document.createElement("div");
    menu.className = "model-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Choose a model");
    // One column, search first: the search with its maker filter and the
    // connect button, then the list, then the dock - the picked model's name
    // with its effort card, price and Speed - pinned at the bottom.
    const searchRow = document.createElement("div");
    searchRow.className = "model-menu-search-row";
    const search = document.createElement("label");
    search.className = "model-menu-search";
    search.appendChild(icon("search", 12));
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.placeholder = "Search models";
    searchInput.setAttribute("aria-label", "Search models");
    search.appendChild(searchInput);
    searchRow.appendChild(search);
    menu.appendChild(searchRow);
    // One button names the maker the list is narrowed to ("All makers" when
    // none) and opens a short list of every maker on the shelf, with its mark
    // and how many names it has. Drawn from the rows themselves, so a maker
    // with no name on this account is not offered.
    let filter: string | null = null;
    const favourites = loadFavourites();
    const favKey = (item: ModelOption) => selectionKey({ provider: item.provider, model: item.model });
    const groupKey = (item: ModelOption) =>
      isOwnKeyProvider(item.provider)
        ? OWN_GROUP
        : isUncensoredModel(item.model)
          ? UNCENSORED_GROUP
          : item.company || OTHER_GROUP;
    const makerName = (key: string | null) =>
      key === null
        ? "All makers"
        : key === FAV_GROUP
          ? "Favourites"
          : key === OWN_GROUP
          ? "Your keys"
          : key === OTHER_GROUP
            ? "More"
            : key;
    const makerMark = (key: string | null) => {
      const mark = document.createElement("span");
      mark.className = "model-menu-maker-logo";
      // The uncensored group wears its hooded mark and "Your keys" wears the
      // shield: neither is a maker, so neither has a maker's mark to wear.
      if (key === UNCENSORED_GROUP) mark.appendChild(uncensoredMark());
      else if (key === FAV_GROUP) mark.appendChild(icon("star", 13));
      else {
        const svg = key && key !== OWN_GROUP && key !== OTHER_GROUP ? providerMark(key) : "";
        if (svg) mark.innerHTML = svg;
        else mark.appendChild(icon(key === OWN_GROUP ? "shield" : "list", 12));
      }
      return mark;
    };
    const makerButton = document.createElement("button");
    makerButton.type = "button";
    makerButton.className = "model-menu-maker";
    makerButton.setAttribute("aria-haspopup", "listbox");
    makerButton.setAttribute("aria-expanded", "false");
    const makers = document.createElement("div");
    makers.className = "model-menu-makers";
    makers.setAttribute("role", "listbox");
    makers.setAttribute("aria-label", "Filter by maker");
    makers.hidden = true;
    const showMakers = (open: boolean) => {
      makers.hidden = !open;
      makerButton.setAttribute("aria-expanded", String(open));
    };
    const drawMakers = () => {
      const counts = new Map<string, number>();
      for (const item of this.menuOptions()) {
        const key = groupKey(item);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      // Own keys always last, the way their rows sit under the shelf.
      const keys = [...counts.keys()].sort((a, b) => Number(a === OWN_GROUP) - Number(b === OWN_GROUP));
      makerButton.hidden = keys.length < 2;
      makerButton.textContent = "";
      const buttonName = document.createElement("span");
      buttonName.textContent = makerName(filter);
      makerButton.append(makerMark(filter), buttonName, icon("down", 12));
      makerButton.title = filter ? `Showing ${makerName(filter)} only` : "Show one maker's models";
      makers.textContent = "";
      const option = (key: string | null, count: number) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "model-menu-maker-option";
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(filter === key));
        button.classList.toggle("active", filter === key);
        const name = document.createElement("span");
        name.className = "model-menu-maker-name";
        name.textContent = makerName(key);
        // The Split rail shows marks only, so the name rides on hover.
        button.title = makerName(key);
        const total = document.createElement("span");
        total.className = "model-menu-maker-count";
        total.textContent = String(count);
        button.append(makerMark(key), name, total);
        button.addEventListener("click", () => {
          filter = key;
          showMakers(false);
          drawMakers();
          renderRows();
          list.scrollTop = 0;
          place();
          searchInput.focus();
        });
        makers.appendChild(button);
      };
      option(null, this.menuOptions().length);
      const favCount = this.menuOptions().filter((item) => favourites.has(favKey(item))).length;
      if (favCount > 0 || document.documentElement.dataset["pickerStyle"] === "split") option(FAV_GROUP, favCount);
      for (const key of keys) option(key, counts.get(key) ?? 0);
    };
    makerButton.addEventListener("click", () => showMakers(makers.hidden));
    // A click anywhere else in the menu folds the maker list away.
    menu.addEventListener("mousedown", (event) => {
      const target = event.target as Node;
      if (!makers.hidden && !makers.contains(target) && !makerButton.contains(target)) showMakers(false);
    });
    // Connect a provider: a name the shelf does not carry is reached by
    // connecting the provider that sells it.
    const connectButton = document.createElement("button");
    connectButton.type = "button";
    connectButton.className = "model-menu-connect";
    connectButton.title = "Connect a provider";
    connectButton.setAttribute("aria-label", "Connect a provider");
    connectButton.appendChild(icon("plus", 14));
    connectButton.addEventListener("click", () => {
      this.closeMenu();
      this.onConnect?.();
    });
    searchRow.append(makerButton, connectButton);
    menu.appendChild(makers);
    // The full lineup can run past the window, so the model list scrolls
    // under the pinned effort card.
    const list = document.createElement("div");
    list.className = "model-menu-list";
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", "Models");
    const renderRows = () => {
      const query = searchInput.value.trim().toLowerCase();
      list.textContent = "";
      this.freeRows = [];
      // The switches are rebuilt with the rows, so the old set is dropped here
      // or paintFusion would repaint elements no longer on screen.
      this.fusionRowEls = [];
      let shown = 0;
      const groups = new Map<
        string,
        { title: string; mark: string; own: boolean; uncensored: boolean; items: ModelOption[] }
      >();
      // A maker the user also holds a key for shows twice - its shelf group on
      // the plan, its Your keys group on the key - so the shelf one says so.
      const keyedMakers = new Set(
        this.menuOptions()
          .filter((item) => isOwnKeyProvider(item.provider))
          .map((item) => connectProvider(item.provider)?.company || item.providerLabel)
      );
      for (const item of this.menuOptions()) {
        const own = isOwnKeyProvider(item.provider);
        const haystack = `${item.label} ${item.company ?? ""} ${item.model} ${item.context} ${own ? item.providerLabel : ""}`.toLowerCase();
        if (query && !haystack.includes(query)) continue;
        if (filter === FAV_GROUP ? !favourites.has(favKey(item)) : filter && groupKey(item) !== filter) continue;
        const key = own
          ? `own:${item.provider}`
          : isUncensoredModel(item.model)
            ? `maker:${UNCENSORED_GROUP}`
            : `maker:${item.company || OTHER_GROUP}`;
        let group = groups.get(key);
        if (!group) {
          const uncensored = isUncensoredModel(item.model);
          const company = own ? connectProvider(item.provider)?.company || item.providerLabel : item.company;
          group = {
            title: own
              ? item.providerLabel
              : uncensored
                ? UNCENSORED_GROUP
                : item.company && keyedMakers.has(item.company)
                  ? `${item.company} · on your plan`
                  : item.company || "More models",
            // A group that is not a maker carries no company's mark.
            mark: uncensored ? "" : providerMark(company),
            own,
            uncensored,
            items: []
          };
          groups.set(key, group);
        }
        group.items.push(item);
      }
      const ordered = [...groups.values()].sort((a, b) => Number(a.own) - Number(b.own));
      let ownHeading = false;
      for (const group of ordered) {
        // The user's own keys sit under their own heading, after the shelf.
        if (group.own && !ownHeading) {
          ownHeading = true;
          const heading = document.createElement("div");
          heading.className = "model-menu-heading";
          heading.textContent = "Your keys";
          list.appendChild(heading);
        }
        const head = document.createElement("div");
        head.className = "model-menu-group";
        head.setAttribute("role", "presentation");
        const headMark = document.createElement("span");
        headMark.className = "model-menu-group-logo";
        if (group.uncensored) headMark.appendChild(uncensoredMark());
        else if (group.mark) headMark.innerHTML = group.mark;
        else headMark.appendChild(icon(group.own ? "shield" : "spark", 11));
        const headName = document.createElement("span");
        headName.className = "model-menu-group-name";
        headName.textContent = group.title;
        const headCount = document.createElement("span");
        headCount.className = "model-menu-group-count";
        headCount.textContent = String(group.items.length);
        // The maker's mark leads the group, so the rows under it carry the name alone.
        head.append(headMark, headName, headCount);
        list.appendChild(head);
        for (const item of group.items) {
          const own = group.own;
          shown += 1;
          const option = document.createElement("button");
          option.type = "button";
          option.className = "model-menu-item";
          option.setAttribute("role", "menuitemradio");
          const active =
            selectionKey({ provider: item.provider, model: item.model }) ===
            selectionKey(this.selection);
          option.classList.toggle("active", active);
          option.setAttribute("aria-checked", String(active));
          // The row is a plain wrapper so the fast switch can sit beside the
          // picker button instead of inside it: a control nested in a button is
          // invalid, and its click would otherwise pick the row as well.
          const row = document.createElement("div");
          row.className = "model-menu-row";
          row.setAttribute("role", "none");
          row.classList.toggle("active", active);
          const name = document.createElement("span");
          name.className = "model-menu-name";
          const label = document.createElement("span");
          label.className = "model-menu-label";
          label.textContent = item.label;
          name.appendChild(label);
          // A name this release added wears a small green "New", so the shelf
          // says what changed without the client reading the update card.
          if (item.isNew) {
            const fresh = document.createElement("span");
            fresh.className = "model-menu-new";
            fresh.textContent = "New";
            name.appendChild(fresh);
          }
          // Free Haiku: a "Free" chip and the day's amount beside the name, and
          // its timer under the row. paintFreeHaiku fills them, so a refresh
          // while the menu is open redraws only these and keeps focus and scroll.
          let freeMeter: HTMLElement | null = null;
          if (!own && isFreeModel(item.model)) {
            const chip = document.createElement("span");
            chip.className = "model-menu-free";
            chip.textContent = "Free";
            const amount = document.createElement("span");
            amount.className = "model-menu-free-amount";
            name.append(chip, amount);
            // Every free name gets its own: one shared slot painted only the last.
            freeMeter = document.createElement("div");
            freeMeter.className = "model-menu-free-meter";
            this.freeRows.push({ chip, amount, meter: freeMeter });
          }
          // A name the dashboard marked "Show as Free" says so in green beside it;
          // the tick lives on the server, so it turns on and off with no release.
          if (!own && priceFree(item.model, item.provider)) {
            const tag = document.createElement("span");
            tag.className = "model-menu-free-tag";
            tag.textContent = "Free";
            name.appendChild(tag);
          }
          // The group's mark again on the row: Classic hides it, the other
          // picker styles (picker-style.css) lay rows out without a group head.
          const rowLogo = headMark.cloneNode(true) as HTMLElement;
          rowLogo.className = "model-menu-row-logo";
          option.append(rowLogo, name);
          // The context size sits at the row's end; Ctrl+N takes its place on hover.
          if (item.context) {
            const context = document.createElement("span");
            context.className = "model-menu-context";
            context.textContent = item.context;
            option.appendChild(context);
          }
          // The first nine rows wear Ctrl+1 to Ctrl+9, and the keys work while
          // the menu is open (onDocumentKeyDown).
          if (shown <= 9) {
            option.dataset.key = String(shown);
            const key = document.createElement("kbd");
            key.className = "model-menu-key";
            key.textContent = `Ctrl+${shown}`;
            option.appendChild(key);
          }
          // A plan-gated name stays on the shelf and carries which plan has it,
          // so a lower plan reads the reason instead of missing the name.
          if (item.planOnly) {
            const note = document.createElement("span");
            note.className = "model-menu-plan";
            note.textContent = item.planOnly;
            option.appendChild(note);
            option.classList.add("plan-only");
          }
          // Hovering a row names its maker; no usage rate is shown.
          option.title = own
            ? `${item.label} on your ${item.providerLabel} key - billed by ${item.providerLabel}, not your plan`
            : item.planOnly
              ? `${item.label} - ${item.planOnly}`
              : item.company ? `${item.label} from ${item.company}` : item.label;
          if (active) {
            const check = icon("check", 14);
            check.classList.add("model-menu-check");
            option.appendChild(check);
          }
          // A pick keeps the menu open: the rows move their check and the effort
          // card redraws for the new name's ladder, price and speed.
          option.addEventListener("click", () => {
            void this.pick({ provider: item.provider, model: item.model }, item.label, Boolean(item.planOnly)).then(() => {
              if (this.menu !== menu) return;
              renderRows();
              menu.querySelector(".model-menu-dock")?.replaceWith(this.buildDock());
              place();
            });
          });
          // Fusion: the switch sits on the row of each name that sells it, so
          // it reads as a property of that name rather than a side setting.
          if (!own && sellsFusion(item.model)) {
            const fusionSwitch = document.createElement("span");
            fusionSwitch.className = "model-menu-switch fusion-inline";
            fusionSwitch.setAttribute("role", "switch");
            // A rebuilt row must open in the state the switch is actually in:
            // the rows are redrawn on a pick and on a search, and painting them
            // off first made an on switch read as off until the next click.
            fusionSwitch.setAttribute("aria-checked", String(this.isFusion));
            if (this.isFusion) fusionSwitch.classList.add("on");
            fusionSwitch.setAttribute("aria-label", FUSION_SWITCH_LABEL);
            fusionSwitch.title = FUSION_SWITCH_HINT;
            const fusionKnob = document.createElement("span");
            fusionKnob.className = "model-menu-switch-knob";
            fusionKnob.appendChild(icon("zap", 8));
            fusionSwitch.appendChild(fusionKnob);
            fusionSwitch.addEventListener("click", (event) => {
              // Never a pick: the switch is its own control beside the row.
              event.stopPropagation();
              // The row's own name, so a switch on a name that is not the
              // current pick turns Fusion on for that name, not against it.
              // Flip what the switch shows: a kept setting under another pick
              // reads off, so a click there turns Fusion on.
              void this.toggleFusionOnRow(!this.isFusion, item);
            });
            row.appendChild(fusionSwitch);
            this.fusionRowEls.push(fusionSwitch);
          }
          // A star to keep the name under Favourites (the Split rail's first mark).
          const starred = favourites.has(favKey(item));
          // A span, not a button: it sits inside the row's button, and its own
          // click and keys never pick the row.
          const star = document.createElement("span");
          star.className = "model-menu-fav";
          star.setAttribute("role", "button");
          star.tabIndex = 0;
          star.classList.toggle("on", starred);
          star.setAttribute("aria-pressed", String(starred));
          star.setAttribute("aria-label", starred ? `Remove ${item.label} from favourites` : `Add ${item.label} to favourites`);
          star.title = starred ? "Remove from favourites" : "Add to favourites";
          star.appendChild(icon("star", 13));
          const toggleStar = (event: Event) => {
            event.preventDefault();
            event.stopPropagation();
            if (favourites.has(favKey(item))) favourites.delete(favKey(item));
            else favourites.add(favKey(item));
            saveFavourites(favourites);
            drawMakers();
            renderRows();
            place();
          };
          star.addEventListener("click", toggleStar);
          star.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") toggleStar(event);
          });
          option.appendChild(star);
          row.prepend(option);
          list.appendChild(row);
          if (freeMeter) list.appendChild(freeMeter);
        }
      }
      // The rows are new, so the ladder lock and every rebuilt switch have to
      // read the current state rather than the one they were drawn with.
      if (this.menu === menu) this.paintFusion();
      // Image & video: the models generate_image and generate_video use. Not a
      // chat model - picking one leaves the chat's model as it is.
      const studio = filter ? [] : this.studioModels.filter((model) =>
        !query || `${model.name} ${model.id} ${model.label} ${model.kind}`.toLowerCase().includes(query));
      if (studio.length) {
        const heading = document.createElement("div");
        heading.className = "model-menu-heading";
        heading.textContent = "Image & video";
        list.appendChild(heading);
        for (const model of studio) {
          shown += 1;
          const active = this.studioPick === model.id;
          const option = document.createElement("button");
          option.type = "button";
          option.className = "model-menu-item";
          option.setAttribute("role", "menuitemcheckbox");
          option.setAttribute("aria-checked", String(active));
          option.classList.toggle("active", active);
          const mark = document.createElement("span");
          mark.className = "model-menu-mark";
          mark.appendChild(icon(model.kind === "video" ? "film" : "image", 12));
          const name = document.createElement("span");
          name.className = "model-menu-name";
          const label = document.createElement("span");
          label.className = "model-menu-label";
          label.textContent = model.name;
          name.appendChild(label);
          const note = document.createElement("span");
          note.className = "model-menu-plan";
          note.textContent = model.kind === "video" ? "Video" : "Image";
          option.append(mark, name, note);
          if (active) {
            const check = icon("check", 14);
            check.classList.add("model-menu-check");
            option.appendChild(check);
          }
          option.title = active
            ? `${model.name} makes your ${model.kind}s - click to go back to the default`
            : `Make ${model.kind}s with ${model.name}`;
          option.addEventListener("click", () => {
            this.studioPick = active ? null : model.id;
            try {
              if (this.studioPick) localStorage.setItem(STUDIO_PICK_KEY, this.studioPick);
              else localStorage.removeItem(STUDIO_PICK_KEY);
            } catch {
              // Kept for this run only.
            }
            void api.pickStudioModel(this.studioPick).catch(() => {});
            renderRows();
          });
          const row = document.createElement("div");
          row.className = "model-menu-row";
          row.setAttribute("role", "none");
          row.classList.toggle("active", active);
          row.appendChild(option);
          list.appendChild(row);
        }
      }
      this.paintFreeHaiku();
      if (shown === 0) {
        const empty = document.createElement("div");
        empty.className = "model-menu-empty";
        empty.textContent =
          filter === FAV_GROUP && !query ? "No favourites yet. Star a model to keep it here." : "No models match";
        list.appendChild(empty);
      }
    };
    // The menu is placed once and pinned by its top, so a search that empties
    // the list would leave it hanging high above the composer with its old
    // height's gap. Placing it again after every render keeps its edge beside
    // the composer as the list shrinks and grows back.
    const place = () => {
      const anchor = this.node.getBoundingClientRect();
      // Never taller than the room on the roomier side of the pill, so it
      // opens clear of the composer instead of hanging over it.
      // Spotlight (centred) and Drawer (full height) sit away from the pill,
      // so picker-style.css sizes them and they are left uncapped.
      menu.style.maxHeight = "";
      const free = ["spotlight", "drawer"].includes(document.documentElement.dataset["pickerStyle"] ?? "");
      const room = Math.max(anchor.top, window.innerHeight - anchor.bottom) - 16;
      if (!free && menu.offsetHeight > room) menu.style.maxHeight = `${Math.max(240, Math.floor(room))}px`;
      // The layout size, not the drawn one: the open animation starts the menu
      // at 96% scale, and a full-height menu placed from that ran off the bottom.
      const size = { width: menu.offsetWidth, height: menu.offsetHeight };
      const left = Math.max(8, Math.min(anchor.left, window.innerWidth - size.width - 8));
      // Open upward when the list fits above the composer; otherwise hang
      // below it, clamped to the window.
      const above = anchor.top - size.height - 8;
      const top =
        above >= 8 ? above : Math.min(anchor.bottom + 8, window.innerHeight - size.height - 8);
      menu.style.left = `${left}px`;
      menu.style.top = `${Math.max(8, top)}px`;
    };
    searchInput.addEventListener("input", () => {
      renderRows();
      list.scrollTop = 0;
      place();
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown") return;
      const first = list.querySelector<HTMLButtonElement>(".model-menu-item");
      if (!first) return;
      event.preventDefault();
      first.focus();
    });
    drawMakers();
    renderRows();
    void api.studioModels().then((models) => {
      this.studioModels = models;
      if (this.menu === menu) {
        renderRows();
        place();
      }
    }).catch(() => {});
    menu.appendChild(list);
    menu.appendChild(this.buildDock());
    // The composer sits at the bottom, so the menu opens upward. Placed after
    // the rows are drawn, so its height is the real one, and placed again by
    // `place` whenever a search changes the list.
    document.body.appendChild(menu);
    menu.style.left = "0px";
    menu.style.top = "0px";
    place();
    this.menu = menu;
    this.placeMenu = place;
    this.node.classList.add("open");
    document.addEventListener("mousedown", this.onDocumentPointerDown, true);
    document.addEventListener("keydown", this.onDocumentKeyDown, true);
    searchInput.focus();
    this.onMenuOpen?.();
  }

  private paintFreeHaiku() {
    const state = this.freeHaiku?.enabled ? this.freeHaiku : null;
    let moved = false;
    for (const { chip, amount, meter } of this.freeRows) {
      chip.hidden = !state;
      amount.hidden = !state;
      amount.textContent = state ? freeDaily(state.allowanceMs) : "";
      if (this.paintFreeMeter(meter, state)) moved = true;
    }
    if (moved) this.placeMenu?.();
  }

  /** One free row's timer: the day's bar and its caption. True when it showed or hid. */
  private paintFreeMeter(meter: HTMLElement, state: FreeHaiku | null): boolean {
    const wasHidden = meter.hidden;
    meter.hidden = !state;
    meter.textContent = "";
    if (state) {
      // The sidebar's usage bar, slimmer: how much of today (and any referral
      // time, which remainingMs already counts) is still there.
      const total = state.allowanceMs + state.bonusMs;
      const pct = total > 0 ? Math.min(100, Math.max(0, (state.remainingMs / total) * 100)) : 0;
      const track = document.createElement("div");
      track.className = "usage-track";
      const fill = document.createElement("div");
      fill.className = "usage-fill";
      fill.style.width = `${pct}%`;
      fill.dataset.level = levelFor(pct);
      track.appendChild(fill);
      // The human check is the one state the client can fix from here, so its
      // caption is a link to the account page; the rest are plain words.
      const verify = state.reason === "verify";
      const caption = document.createElement(verify ? "button" : "span");
      caption.className = "model-menu-free-caption";
      caption.textContent = freeCaption(state);
      if (verify) {
        (caption as HTMLButtonElement).type = "button";
        caption.classList.add("link");
        caption.addEventListener("click", () => {
          this.closeMenu();
          void api.openExternal(FREE_HAIKU_VERIFY_URL).catch(() => {});
        });
      }
      meter.append(track, caption);
      // Once started an hour runs straight through, so the button says so.
      if (freeHourStartable(state)) {
        const start = document.createElement("button");
        start.type = "button";
        start.className = "model-menu-free-caption link";
        start.textContent = "Start free hour";
        start.title = "Starts a free hour now. It runs straight through and cannot be paused.";
        start.addEventListener("click", (event) => {
          // The row underneath would pick the model and close the menu first.
          event.stopPropagation();
          this.onStartFreeHour?.();
        });
        meter.append(start);
      }
    }
    return wasHidden !== meter.hidden;
  }

  /**
   * The dock under the list, for the picked model: its maker's mark, name and
   * window, then its effort card (its own ladder on a rail), its price and
   * Speed (the fast switch, on the one name that sells it). Rebuilt whole on a
   * pick, since the ladder and price change with it.
   */
  private buildDock(): HTMLElement {
    const side = document.createElement("div");
    side.className = "model-menu-dock";
    // The name the settings below belong to, so they never read as global.
    const match = findModelOption(this.selection.provider, this.selection.model);
    const head = document.createElement("div");
    head.className = "model-menu-dock-head";
    const mark = document.createElement("span");
    mark.className = "model-menu-dock-logo";
    const svg = providerMark(match?.company);
    if (svg) mark.innerHTML = svg;
    else mark.appendChild(icon("zap", 13));
    const name = document.createElement("span");
    name.className = "model-menu-dock-name";
    name.textContent = match?.label ?? this.selection.model;
    head.append(mark, name);
    if (match?.context) {
      const context = document.createElement("span");
      context.className = "model-menu-dock-context";
      context.textContent = `${match.context} context`;
      head.appendChild(context);
    }
    // The effort card, and the Fast switch beside it on the name that sells it.
    const controls = document.createElement("div");
    controls.className = "model-menu-dock-controls";
    controls.appendChild(this.buildEffortCard());
    side.append(head, controls);

    // The name's price card: one row per stream in USD per 1M tokens. Only the
    // names the owner asked for show it (`models::priceRows`), so every other
    // name keeps the top exactly as it was.
    const fusedCard = this.isFusion;
    // The dashboard can mark a name Free: the card then says so in place of its figures.
    const free = priceFree(this.selection.model, this.selection.provider);
    const card = free ? [] : priceRows(this.selection.model, Date.now(), this.selection.provider, fusedCard);
    if (free) {
      const box = document.createElement("div");
      box.className = "model-menu-price";
      const label = document.createElement("div");
      label.className = "model-menu-price-head";
      label.textContent = "Price";
      const streams = document.createElement("div");
      streams.className = "model-menu-price-streams";
      const now = document.createElement("span");
      now.className = "model-menu-price-now on-free";
      now.textContent = "Free";
      streams.appendChild(now);
      box.append(label, streams);
      side.appendChild(box);
    }
    if (card.length > 0) {
      const promo = this.selection.model === CARBON_MODEL && carbonPromoRunning();
      // The Everyday names wear a standing half-price cut, not an offer with an
      // end date. Fusion wins when both could apply, the way `priceRows` scales.
      const cutCard =
        !promo && !fusedCard && !serverPriceCard(this.selection.model) && displayCut(this.selection.model);
      const box = document.createElement("div");
      box.className = "model-menu-price";
      // "Price per 1M" and, at the end of that line, the offer's badge.
      const label = document.createElement("div");
      label.className = "model-menu-price-head";
      label.append(document.createTextNode("Price per 1M"));
      const tag = document.createElement("span");
      tag.className = promo
        ? "model-menu-price-tag offer"
        : cutCard
          ? "model-menu-price-tag cut"
          : fusedCard
            ? "model-menu-price-tag fusion"
            : "";
      if (tag.className) {
        tag.textContent = promo
          ? "Launch offer"
          : cutCard
            ? `${Math.round(EVERYDAY_CUT * 100)}% off`
            : "Fusion −50%";
        label.appendChild(tag);
        // A badge gives the label the whole first line, and the figures the next.
        box.classList.add("tagged");
      }
      box.appendChild(label);
      // Input, Output and Cached on one line, spread across its width.
      const streams = document.createElement("div");
      streams.className = "model-menu-price-streams";
      for (const row of card) {
        const line = document.createElement("div");
        line.className = "model-menu-price-row";
        const stream = document.createElement("span");
        stream.className = "model-menu-price-stream";
        stream.textContent = row.stream;
        const figures = document.createElement("span");
        figures.className = "model-menu-price-figures";
        if (row.after !== row.before) {
          const before = document.createElement("s");
          before.className = "model-menu-price-before";
          before.textContent = priceLabel(row.before);
          figures.appendChild(before);
        }
        const now = document.createElement("span");
        now.className = promo
          ? "model-menu-price-now on-offer"
          : cutCard
            ? "model-menu-price-now on-cut"
            : fusedCard
              ? "model-menu-price-now on-fusion"
              : "model-menu-price-now";
        now.textContent = priceLabel(row.after);
        figures.appendChild(now);
        line.append(stream, figures);
        streams.appendChild(line);
      }
      box.appendChild(streams);
      if (promo) {
        const until = document.createElement("div");
        until.className = "model-menu-price-note";
        until.textContent = `until ${CARBON_PROMO_ENDS}, then the full price`;
        box.appendChild(until);
      }
      side.appendChild(box);
    }

    // Fast: off is the name's own pace, on is the fast pace with every token
    // billed at twice the rate. Only the name sold with it shows the switch.
    const speed = document.createElement("button");
    speed.type = "button";
    speed.className = "model-menu-fast";
    speed.setAttribute("role", "switch");
    speed.title = "Fast mode: up to 65 tok/s, billed at 2× usage";
    const speedLabel = document.createElement("span");
    speedLabel.textContent = "Fast 2×";
    const toggle = document.createElement("span");
    toggle.className = "model-menu-switch";
    const knob = document.createElement("span");
    knob.className = "model-menu-switch-knob";
    knob.appendChild(icon("zap", 8));
    toggle.appendChild(knob);
    speed.append(icon("zap", 12), speedLabel, toggle);
    speed.addEventListener("click", () => void this.toggleFast(!this.fast));
    this.speedEl = speed;
    controls.appendChild(speed);
    // The Split look's bottom bar: Standard | Fast, the same switch as two choices.
    const seg = document.createElement("div");
    seg.className = "model-menu-speed";
    const pill = document.createElement("div");
    pill.className = "model-menu-speed-pill";
    pill.setAttribute("role", "radiogroup");
    pill.setAttribute("aria-label", "Speed");
    seg.appendChild(pill);
    const choice = (text: string, fastOn: boolean) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "radio");
      if (fastOn) button.appendChild(icon("zap", 12));
      button.appendChild(document.createTextNode(text));
      button.addEventListener("click", () => {
        if (this.fast !== fastOn) void this.toggleFast(fastOn);
      });
      pill.appendChild(button);
    };
    choice("Standard", false);
    choice("Fast", true);
    this.speedSegEl = seg;
    side.appendChild(seg);
    this.paintSpeed();

    return side;
  }

  /**
   * The effort control: one micro-label row and a rail whose stops come from
   * the selected model's own ladder - four levels, or GPT-6 Astra's six.
   * Dragging previews live, and the level is only saved once the pointer is
   * released so a drag does not write to disk on every pixel.
   */
  private buildEffortCard(): HTMLElement {
    const card = document.createElement("div");
    card.className = "effort-card";
    this.effortCardEl = card;
    const levels = this.effortLevels();
    // Fusion sets the depth itself, so the rail is not offered at all: the card
    // names "Automated" as the level in force. A dimmed rail still read as a
    // choice the client had to make.
    const fusedNow = this.fusion && sellsFusion(this.selection.model);
    card.classList.toggle("automated", fusedNow);

    const head = document.createElement("div");
    head.className = "effort-head";
    const title = document.createElement("span");
    title.className = "effort-title";
    title.textContent = "Reasoning effort";
    // The level in force, as a small badge in the level's own colour.
    this.effortValueEl = document.createElement("span");
    this.effortValueEl.className = "effort-value";
    head.append(title, this.effortValueEl);
    card.appendChild(head);

    // A name with one level (a dashboard ladder of one) has nothing to slide between, so the
    // card names that level and drops the rail, which drew a lone thumb.
    if (fusedNow || levels.length < 2) {
      this.effortSliderEl = null;
      this.effortFillEl = null;
      this.effortThumbEl = null;
      this.effortStopEls = [];
      this.effortTickEls = [];
      this.effortOptionEls = [];
      this.renderEffort();
      return card;
    }

    const slider = document.createElement("div");
    slider.className = "effort-slider";
    slider.setAttribute("role", "slider");
    slider.tabIndex = 0;
    slider.setAttribute("aria-label", "Reasoning effort");
    slider.setAttribute("aria-valuemin", "0");
    slider.setAttribute("aria-valuemax", String(levels.length - 1));
    this.effortSliderEl = slider;

    const rail = document.createElement("div");
    rail.className = "effort-rail";
    const track = document.createElement("div");
    track.className = "effort-track";
    this.effortFillEl = document.createElement("div");
    this.effortFillEl.className = "effort-fill";
    track.appendChild(this.effortFillEl);
    const ticks = document.createElement("div");
    ticks.className = "effort-ticks";
    this.effortTickEls = levels.map(() => ticks.appendChild(document.createElement("i")));
    this.effortThumbEl = document.createElement("div");
    this.effortThumbEl.className = "effort-thumb";
    rail.appendChild(track);
    rail.appendChild(ticks);
    rail.appendChild(this.effortThumbEl);
    slider.appendChild(rail);
    const last = levels.length - 1;
    // Every stop named under the rail, so each model's own ladder shows at a
    // glance (six on Astra and Sol, Extra High or High on the capped names).
    const stops = document.createElement("div");
    stops.className = "effort-stops";
    // A long ladder gives up its middle names when Fast sits beside the card.
    stops.classList.toggle("many", levels.length > 4);
    this.effortStopEls = levels.map((level, index) => {
      const stop = document.createElement("span");
      stop.textContent = level.label;
      stop.style.left = `${last > 0 ? (index / last) * 100 : 0}%`;
      stops.appendChild(stop);
      return stop;
    });
    slider.appendChild(stops);

    card.appendChild(slider);

    const indexAt = (clientX: number) => {
      const rect = rail.getBoundingClientRect();
      const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
      return Math.round(Math.min(1, Math.max(0, ratio)) * last);
    };
    let dragging = false;
    let committed = this.effort;
    const apply = (index: number, commit: boolean) => {
      const level = levels[index];
      if (!level) return;
      this.effort = level.id;
      this.renderEffort();
      if (commit && level.id !== committed) {
        committed = level.id;
        // Landing on Max sets off the burst, once per save, never mid-drag.
        if (level.id === "max" || level.id === "ultra") maxBurst(card, level.id);
        void this.onEffortChange?.(level.id);
      }
    };
    slider.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      dragging = true;
      committed = this.effort;
      slider.setPointerCapture(event.pointerId);
      apply(indexAt(event.clientX), false);
    });
    slider.addEventListener("pointermove", (event) => {
      if (dragging) apply(indexAt(event.clientX), false);
    });
    const release = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try {
        slider.releasePointerCapture(event.pointerId);
      } catch {
        /* the pointer was already released */
      }
      apply(indexAt(event.clientX), true);
    };
    slider.addEventListener("pointerup", release);
    slider.addEventListener("pointercancel", release);
    slider.addEventListener("keydown", (event) => {
      const index = effortIndexFor(levels, this.effort);
      if (event.key === "ArrowRight" || event.key === "ArrowUp") {
        event.preventDefault();
        apply(Math.min(last, index + 1), true);
      } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
        event.preventDefault();
        apply(Math.max(0, index - 1), true);
      } else if (event.key === "Home") {
        event.preventDefault();
        apply(0, true);
      } else if (event.key === "End") {
        event.preventDefault();
        apply(last, true);
      }
    });

    // The same levels as rows (the Split look shows these instead of the rail).
    const optionList = document.createElement("div");
    optionList.className = "effort-list";
    optionList.setAttribute("role", "radiogroup");
    optionList.setAttribute("aria-label", "Reasoning effort");
    const standard = effortIndexFor(levels, DEFAULT_EFFORT);
    this.effortOptionEls = levels.map((level, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "effort-option";
      option.setAttribute("role", "radio");
      option.title = level.hint;
      const name = document.createElement("span");
      name.className = "effort-option-name";
      name.textContent = level.label;
      option.appendChild(name);
      if (index === standard) {
        const tag = document.createElement("span");
        tag.className = "effort-option-default";
        tag.textContent = "Default";
        option.appendChild(tag);
      }
      const check = icon("check", 14);
      check.classList.add("effort-option-check");
      option.appendChild(check);
      option.addEventListener("click", () => apply(index, true));
      optionList.appendChild(option);
      return option;
    });
    card.appendChild(optionList);

    this.renderEffort();
    return card;
  }

  private renderEffort() {
    const levels = this.effortLevels();
    const index = effortIndexFor(levels, this.effort);
    const level = levels[index] ?? levels[0];
    // Fusion owns the depth while it is on, so the card says so instead of
    // naming a level the run will not be using.
    const fused = this.fusion && sellsFusion(this.selection.model);
    const pct = fused ? 100 : levels.length > 1 ? (index / (levels.length - 1)) * 100 : 0;
    if (this.effortValueEl) this.effortValueEl.textContent = fused ? "Automated" : level?.label ?? "";
    if (this.effortFillEl) this.effortFillEl.style.width = `${pct}%`;
    if (this.effortThumbEl) this.effortThumbEl.style.left = `${pct}%`;
    // The card warms with the level: cool at the bottom, hottest at the top.
    this.effortCardEl?.style.setProperty("--effort-heat", `${Math.round(pct)}%`);
    // Ultra keeps its rail alive while it is the level in force (app.css).
    this.effortCardEl?.classList.toggle("ultra", !fused && level?.id === "ultra");
    // What the level does is not drawn in the card, to keep it thin: hovering it says so.
    if (this.effortCardEl) this.effortCardEl.title = fused ? FUSION_SWITCH_HINT : level?.hint ?? "";
    this.effortTickEls.forEach((tick, tickIndex) => tick.classList.toggle("on", tickIndex <= index));
    this.effortOptionEls.forEach((option, optionIndex) => {
      option.classList.toggle("active", optionIndex === index);
      option.setAttribute("aria-checked", String(optionIndex === index));
    });
    this.effortStopEls.forEach((stop, stopIndex) => {
      stop.classList.toggle("active", stopIndex === index);
      stop.classList.toggle("passed", stopIndex < index);
    });
    if (this.effortSliderEl && level) {
      this.effortSliderEl.setAttribute("aria-valuenow", String(index));
      this.effortSliderEl.setAttribute("aria-valuetext", level.label);
      this.effortSliderEl.title = level.hint;
    }
  }

  /**
   * A pick from the menu. A heavy name on a plan below Max asks first; the
   * current model stays until the client says yes, so a stray click on an
   * Opus row never switches a Plus account onto it unnoticed. A row locked to
   * a bigger plan already says so on the row, so it skips the usage warning.
   */
  private async pick(selection: ModelSelection, label: string, locked = false) {
    const warning = locked || isOwnKeyProvider(selection.provider) ? undefined : heavyUsageWarning(selection.model);
    if (warning && selectionKey(selection) !== selectionKey(this.selection)) {
      const proceed = await confirmAction({
        title: `Switch to ${label}?`,
        message: warning,
        confirmLabel: `Use ${label}`,
        tone: "primary"
      });
      if (!proceed) return;
    }
    await this.select(selection);
  }

  private async select(selection: ModelSelection) {
    const previous = this.selection;
    this.selection = selection;
    this.renderLabel();
    try {
      await this.onChange(selection);
    } catch {
      this.selection = previous;
      this.renderLabel();
      showToast("Could not switch model", true);
    }
  }
}
