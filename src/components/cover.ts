// The cover page: the sketched-leaf H, the name, and - while signed out - Log in
// and Register. See docs/COVER-PAGE-PLAN.md for when it shows.
//
//   splash  opened signed in: the H and the name, gone by itself
//   gate    signed out: plus Log in / Register / Not now
//
// A successful sign-in from the gate plays the welcome: the buttons step
// aside, a voice says "Welcome to Hormachuelos", and the page fades slowly
// away.
import "./cover.css";
import { CoverArt, leafWordInto } from "./cover-art";
import welcomeVoice from "../assets/welcome.mp3";

export type CoverMode = "splash" | "gate";

/** The splash never flashes past, and never holds the app up. */
const SPLASH_MIN_MS = 600;
const SPLASH_MAX_MS = 1500;
/** How long the welcome takes to fade the page away. */
const FADE_MS = 2200;
/** The leaf name's height, in ems of the name's own font size. */
const WORD_EM = 1.3;

export class Cover {
  readonly node: HTMLElement;
  /** The leaf H, or null where the engine could not give it a canvas. */
  private art: CoverArt | null;
  private mark: HTMLElement;
  private name: HTMLElement;
  private reflection: HTMLElement;
  private nameDressed = false;
  private shownAt = performance.now();
  private mode: CoverMode = "splash";
  private leaving = false;
  /** Bumped on every show, so a fade that was overtaken leaves the cover be. */
  private shown = 0;

  /**
   * `motion: "always"` keeps the leaves' idle breeze even when Windows asks
   * for reduced motion (Settings > Accessibility > Visual effects > Animation
   * effects). The default, "auto", follows that setting.
   */
  constructor(
    private handlers: { onLogin: () => void; onRegister: () => void; onDismiss: () => void },
    motion: "auto" | "always" = "auto"
  ) {
    const stillMotion = motion === "auto" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.node = document.createElement("div");
    this.node.className = "cover is-splash";
    this.node.setAttribute("role", "dialog");
    this.node.setAttribute("aria-label", "HORMACHUELOS");

    this.mark = document.createElement("div");
    this.mark.className = "cover-mark";
    // The art is decoration. This runs at the top of main.ts, before anything
    // is on screen: a WebKit that cannot paint it (0.2.90 - 0.2.92 left older
    // Macs on a blank cream window) must get the cover without it, never a
    // dead page.
    try {
      this.art = new CoverArt(() => this.mark.getBoundingClientRect(), stillMotion);
    } catch {
      this.art = null;
    }

    const name = document.createElement("div");
    name.className = "cover-name";
    name.textContent = "HORMACHUELOS";
    const reflection = document.createElement("div");
    reflection.className = "cover-name cover-reflection";
    reflection.textContent = "HORMACHUELOS";
    reflection.setAttribute("aria-hidden", "true");
    this.name = name;
    this.reflection = reflection;

    const login = document.createElement("button");
    login.type = "button";
    login.className = "cover-btn cover-login";
    login.textContent = "Log in";
    login.addEventListener("click", () => this.handlers.onLogin());
    const register = document.createElement("button");
    register.type = "button";
    register.className = "cover-btn cover-register";
    register.textContent = "Register";
    register.addEventListener("click", () => this.handlers.onRegister());
    const buttons = document.createElement("div");
    buttons.className = "cover-buttons";
    buttons.append(login, register);

    const later = document.createElement("button");
    later.type = "button";
    later.className = "cover-later";
    later.textContent = "Not now";
    later.addEventListener("click", () => this.dismiss());

    const actions = document.createElement("div");
    actions.className = "cover-actions";
    actions.append(buttons, later);

    const stack = document.createElement("div");
    stack.className = "cover-stack";
    stack.append(this.mark, name, reflection, actions);

    if (this.art) this.node.appendChild(this.art.canvas);
    this.node.appendChild(stack);
    this.node.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.mode === "gate" && !this.leaving) {
        event.preventDefault();
        this.dismiss();
      }
    });
  }

  /** Put the cover on screen in the given mode. */
  show(mode: CoverMode) {
    this.mode = mode;
    this.leaving = false;
    this.shown++;
    this.node.classList.remove("is-leaving", "is-welcoming");
    this.node.style.removeProperty("--cover-fade");
    this.node.classList.toggle("is-splash", mode === "splash");
    this.node.classList.toggle("is-gate", mode === "gate");
    if (!this.node.isConnected) {
      document.body.appendChild(this.node);
      this.shownAt = performance.now();
      this.art?.start();
      // The name shows as text at once; its leaves are painted a moment later,
      // so the first frame never waits on them.
      window.setTimeout(() => this.dressName(), 0);
    }
    if (mode === "gate") {
      requestAnimationFrame(() => this.node.querySelector<HTMLButtonElement>(".cover-login")?.focus());
    } else {
      // The account check normally answers in a blink, from what is stored on
      // this PC; if it has not by now, the splash steps aside anyway.
      window.setTimeout(() => {
        if (this.visible && this.mode === "splash") void this.leave(400);
      }, SPLASH_MAX_MS);
    }
  }

  get visible(): boolean {
    return this.node.isConnected && !this.leaving;
  }

  get isGate(): boolean {
    return this.visible && this.mode === "gate";
  }

  /** Signed in at start: let the splash be seen briefly, then fade. */
  finishSplash() {
    if (!this.visible || this.mode !== "splash") return;
    const waited = performance.now() - this.shownAt;
    window.setTimeout(() => void this.leave(400), Math.max(0, SPLASH_MIN_MS - waited));
  }

  /**
   * The welcome after a sign-in from the gate: the voice, then a slow fade.
   * Resolves when the cover is gone.
   */
  async welcome(): Promise<void> {
    if (!this.visible) return;
    this.leaving = true;
    this.node.classList.add("is-welcoming");
    void this.say();
    await this.leave(FADE_MS);
  }

  /** "Not now": the app as it is signed out today, until the next launch. */
  dismiss() {
    if (!this.visible) return;
    void this.leave(300).then(() => this.handlers.onDismiss());
  }

  /** Remove at once - started in the tray, so nobody is looking. */
  remove() {
    this.art?.stop();
    this.node.remove();
  }

  /** The name, heaped from leaves like the H: one picture for the name and its reflection. */
  private dressName() {
    if (this.nameDressed || !this.node.isConnected) return;
    this.nameDressed = true;
    leafWordInto([this.name, this.reflection], "HORMACHUELOS", WORD_EM);
  }

  private async leave(ms: number) {
    const shown = this.shown;
    this.leaving = true;
    this.node.style.setProperty("--cover-fade", `${ms}ms`);
    this.node.classList.add("is-leaving");
    await new Promise((resolve) => window.setTimeout(resolve, ms));
    // Shown again while fading (a quick sign-out): that cover stays up.
    if (shown === this.shown) this.remove();
  }

  private async say() {
    try {
      const voice = new Audio(welcomeVoice);
      voice.volume = 0.9;
      await voice.play();
    } catch {
      /* Sound blocked or no output device: the welcome is still seen. */
    }
  }
}
