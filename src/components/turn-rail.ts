import { motionOn } from "./effects";

export interface RailTurn {
  el: HTMLElement;
  prompt: string;
  /** Read only when the tick is pointed at: a streaming reply is still growing. */
  reply: () => string;
}

/** A single turn needs no map. */
const MIN_TURNS = 2;
/** The turn being read is the last one starting above this line: 96px down, or a fifth of a short view. */
const READING_LINE_PX = 96;
/** A jump leaves this much room above the message. */
const LAND_GAP_PX = 24;
/** One tick's slot, and the padding at each end of the column. */
const TICK_PX = 10;
const INSET_PX = 6;
/** The column scrolls inside itself past this height. */
const MAX_RAIL_PX = 420;
/** Room kept free above and below the rail, so it never sits on the jump buttons. */
const CLEAR_PX = 96;
/** In a transcript narrower than this the ticks would crowd the messages. */
const MIN_WIDTH_PX = 520;
/** The fade at a scrollable end of the column; the active tick is kept out of it. */
const FADE_PX = 24;

let rails = 0;

export class TurnRail {
  readonly node = document.createElement("nav");
  private ticks = document.createElement("div");
  private preview = document.createElement("div");
  private previewAsk = document.createElement("div");
  private previewReply = document.createElement("div");
  private turns: RailTurn[] = [];
  private marks: HTMLButtonElement[] = [];
  private active = -1;
  private previewing = -1;
  private probeFrame = 0;
  private buildFrame = 0;
  private pointerInside = false;
  /** The turn a jump landed on, as long as the view stays where the jump left it. */
  private landed: { index: number; top: number } | null = null;

  constructor(
    private transcript: HTMLElement,
    private readTurns: () => RailTurn[],
    private isPinned: () => boolean,
    /** Called before a jump moves the view, so the stream stops following. */
    private beforeJump: () => void
  ) {
    this.node.className = "turn-rail";
    this.node.setAttribute("aria-label", "Your messages");
    this.node.hidden = true;
    this.ticks.className = "turn-rail-ticks";
    this.preview.className = "turn-preview";
    this.preview.id = `turn-preview-${++rails}`;
    this.preview.setAttribute("role", "tooltip");
    this.preview.hidden = true;
    this.previewAsk.className = "turn-preview-ask";
    this.previewReply.className = "turn-preview-reply";
    this.preview.append(this.previewAsk, this.previewReply);
    this.node.append(this.ticks, this.preview);

    // A message added or removed changes the turns; nothing inside one does.
    new MutationObserver(() => this.rebuildSoon()).observe(transcript, { childList: true });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => this.place()).observe(transcript);
    this.ticks.addEventListener("scroll", () => this.syncFades(), { passive: true });
    // While the pointer works the rail, keeping the active tick in view must not move it under the hand.
    this.node.addEventListener("pointerenter", () => (this.pointerInside = true));
    this.node.addEventListener("pointerleave", () => {
      this.pointerInside = false;
      this.showPreview(-1);
    });
    this.ticks.addEventListener("pointermove", (event) => this.showPreview(this.indexOf(event.target)));
    this.ticks.addEventListener("click", (event) => {
      const index = this.indexOf(event.target);
      if (index >= 0) this.jump(index);
    });
    this.ticks.addEventListener("focusin", (event) => this.showPreview(this.indexOf(event.target)));
    this.ticks.addEventListener("focusout", () => this.showPreview(-1));
    // One Tab stop for the whole rail; the arrows walk it.
    this.ticks.addEventListener("keydown", (event) => {
      const index = this.indexOf(event.target);
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (index < 0 || step === 0) return;
      event.preventDefault();
      this.marks[Math.max(0, Math.min(this.marks.length - 1, index + step))]?.focus();
    });
  }

  /** Find the turn being read, at most once a frame. Call on every transcript scroll. */
  track() {
    if (this.probeFrame || this.node.hidden) return;
    this.probeFrame = requestAnimationFrame(() => {
      this.probeFrame = 0;
      this.setActive(this.reading());
    });
  }

  private rebuildSoon() {
    if (this.buildFrame) return;
    this.buildFrame = requestAnimationFrame(() => {
      this.buildFrame = 0;
      this.rebuild();
    });
  }

  private rebuild() {
    this.turns = this.readTurns();
    const count = this.turns.length;
    while (this.marks.length < count) {
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "turn-mark";
      mark.tabIndex = -1;
      mark.dataset.index = String(this.marks.length);
      mark.setAttribute("aria-label", `Go to message ${this.marks.length + 1}`);
      this.marks.push(mark);
      this.ticks.appendChild(mark);
    }
    while (this.marks.length > count) this.marks.pop()?.remove();
    if (this.active >= count) this.active = -1;
    this.showPreview(-1);
    this.landed = null;
    this.place();
  }

  /** Center the rail on the transcript, short enough to leave the jump buttons clear. */
  private place() {
    const view = this.transcript;
    const room = Math.min(MAX_RAIL_PX, view.clientHeight - 2 * CLEAR_PX);
    const show = this.turns.length >= MIN_TURNS && view.clientWidth >= MIN_WIDTH_PX && room >= 3 * TICK_PX;
    if (this.node.hidden === show) this.node.hidden = !show;
    if (!show) {
      this.showPreview(-1);
      return;
    }
    this.node.style.top = `${view.offsetTop + view.clientHeight / 2}px`;
    this.ticks.style.maxHeight = `${room}px`;
    this.syncFades();
    this.track();
  }

  private reading(): number {
    const count = this.turns.length;
    if (count === 0) return -1;
    const view = this.transcript;
    if (this.landed?.top === view.scrollTop) return this.landed.index;
    this.landed = null;
    if (this.isPinned()) return count - 1;
    const box = view.getBoundingClientRect();
    const line = box.top + Math.min(READING_LINE_PX, box.height * 0.2);
    // The turns run down the page in order, so a binary search reads few boxes.
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.turns[middle].el.getBoundingClientRect().top > line) high = middle;
      else low = middle + 1;
    }
    return Math.max(0, low - 1);
  }

  private setActive(index: number) {
    if (index === this.active) return;
    const old = this.marks[this.active];
    if (old) {
      old.classList.remove("is-active");
      old.removeAttribute("aria-current");
      old.tabIndex = -1;
    }
    this.active = index;
    const mark = this.marks[index];
    if (!mark) return;
    mark.classList.add("is-active");
    mark.setAttribute("aria-current", "true");
    mark.tabIndex = 0;
    if (!this.pointerInside) this.reveal(index);
  }

  /** Bring a turn's message to the top of the view, with a little room above it. */
  private jump(index: number) {
    const turn = this.turns[index];
    if (!turn?.el.isConnected) return;
    this.beforeJump();
    const view = this.transcript;
    // Straight there, like the jump buttons: a long animated scroll is dizzying.
    view.scrollTop += turn.el.getBoundingClientRect().top - view.getBoundingClientRect().top - LAND_GAP_PX;
    // Near the end the view cannot scroll that far; the clicked turn still counts as the one being read.
    this.landed = { index, top: view.scrollTop };
    this.setActive(index);
  }

  /** Scroll the column so the active tick sits clear of the faded ends. */
  private reveal(index: number) {
    const column = this.ticks;
    const center = INSET_PX + index * TICK_PX + TICK_PX / 2;
    if (center >= column.scrollTop + FADE_PX && center <= column.scrollTop + column.clientHeight - FADE_PX) return;
    const still = !motionOn() || matchMedia("(prefers-reduced-motion: reduce)").matches;
    column.scrollTo({ top: center - column.clientHeight / 2, behavior: still ? "auto" : "smooth" });
  }

  private syncFades() {
    const column = this.ticks;
    column.classList.toggle("fade-top", column.scrollTop > 1);
    column.classList.toggle("fade-bottom", column.scrollTop < column.scrollHeight - column.clientHeight - 1);
  }

  private showPreview(index: number) {
    if (index === this.previewing) return;
    const old = this.marks[this.previewing];
    if (old) {
      old.classList.remove("is-preview");
      old.removeAttribute("aria-describedby");
    }
    this.previewing = index;
    const turn = this.turns[index];
    const mark = this.marks[index];
    if (!turn || !mark) {
      this.preview.hidden = true;
      return;
    }
    mark.classList.add("is-preview");
    mark.setAttribute("aria-describedby", this.preview.id);
    this.previewAsk.textContent = turn.prompt.trim() || `Message ${index + 1}`;
    const reply = turn.reply().replace(/\s+/g, " ").trim().slice(0, 280);
    this.previewReply.textContent = reply;
    this.previewReply.hidden = reply === "";
    const center = mark.offsetTop - this.ticks.scrollTop + TICK_PX / 2;
    this.preview.style.setProperty("--turn-at", `${center}px`);
    this.preview.hidden = false;
  }

  private indexOf(target: EventTarget | null): number {
    const mark = target instanceof Element ? target.closest<HTMLElement>(".turn-mark") : null;
    return mark ? Number(mark.dataset.index) : -1;
  }
}
