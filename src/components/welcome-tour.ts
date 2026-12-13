/**
 * The welcome tour: a one-minute walk past the app's best buttons, shown once
 * per PC after the first sign-in (main.ts decides when), and again from
 * Settings > About or /tour.
 *
 * Each step lights up one real control - a hole cut in a dimmed sheet - and
 * puts a small paper card beside it. A control that is not on screen (the
 * sidebar folded away, a top-bar button hidden) gets its card in the middle
 * instead, so the tour never points at nothing. Plain words only: no model
 * makers, no providers.
 */

import "./welcome-tour.css";
import { HAS_DESKTOP_CONTROL } from "../platform";

/** Remembers that this PC has seen the tour. */
const SEEN_KEY = "horma-welcome-tour-v1";
/** Remembers that this PC has seen the Boost guide. */
const BOOST_SEEN_KEY = "horma-boost-tour-v1";

/** Space between a lit control and the edge of its hole, and between the hole and the card. */
const HOLE_PAD = 6;
const CARD_GAP = 14;
const EDGE = 16;

/** What "You're ready" offers to put in the message box. Never sent by itself. */
const IDEAS = [
  "A landing page for my bakery, with a menu and a contact form",
  "A simple snake game I can play in the browser",
  "A to-do list app that keeps my tasks after I close it",
];

function seen(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    // Storage blocked: never show it on every launch.
    return true;
  }
}

function markSeen(key: string) {
  try {
    window.localStorage.setItem(key, String(Date.now()));
  } catch {
    /* nothing to remember with */
  }
}

export function tourSeen(): boolean {
  return seen(SEEN_KEY);
}

/** True once this PC has seen the Boost guide (or storage is blocked). */
export function boostTourSeen(): boolean {
  return seen(BOOST_SEEN_KEY);
}

/** True while either tour is showing. */
export function tourOpen(): boolean {
  return open;
}

export interface TourHandlers {
  /** The open chat's message box, the first thing the tour lights up. */
  composer: () => HTMLElement | null;
  /** Put an idea in the message box, ready to edit or send. */
  tryIdea: (text: string) => void;
  /** The tour is gone, finished or skipped. */
  onClose: () => void;
}

interface Step {
  title: string;
  text: string;
  /** The controls to light up together; none on screen = a card in the middle. */
  targets: () => (HTMLElement | null)[];
  /** Scroll the first target into view first (a card inside the chat, not a fixed control). */
  reveal?: boolean;
}

/** The card a tour opens with, and the one it ends on. */
interface EndCard {
  count: string;
  title: string;
  text: string;
  /** The main button: "Show me" on the first card, the last word on the last. */
  go: string;
}

interface TourSpec {
  intro: EndCard;
  steps: Step[];
  outro: EndCard & { ideas?: { label: string; run: () => void }[] };
  /** The way out on every card but the last ("Skip the tour", "Not now"). */
  skip: string;
  onClose: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector);

/** The box around every target that is really on screen, or null. */
function litArea(targets: (HTMLElement | null)[]): DOMRect | null {
  const rects = targets
    .filter((node): node is HTMLElement => node !== null && node.isConnected)
    .map((node) => node.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight);
  if (!rects.length) return null;
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

function tourSteps(handlers: TourHandlers): Step[] {
  const computer = HAS_DESKTOP_CONTROL ? " It can even use your computer: ask it to open an app and do a task for you." : "";
  return [
    {
      title: "Tell it what to build",
      text:
        "Type what you want - a website, an app, a game. Attach or drop files and pictures, or tap the mic to talk. " +
        "Type / for shortcuts like /goal, which keeps it working until a big job is done." +
        computer,
      targets: () => [handlers.composer()],
    },
    {
      title: "Pick a model",
      text: "Choose which AI answers you. Free models are included with every account. Inside this menu, Reasoning effort sets how hard it thinks.",
      targets: () => [find(".model-pill")],
    },
    {
      title: "Choose how it works",
      text: "Plan makes a plan first, Build gets straight to work. Here you also choose how much it may do on its own: Ask for approval, Approve for me, or Full access.",
      targets: () => [find(".mode-pill")],
    },
    {
      title: "Watch it come to life",
      text: "Open the panel to see your website or app running while it is being built.",
      targets: () => [find(".app-header .panel-toggle")],
    },
    {
      title: "Use it from your phone",
      text: "Connect your phone to send messages and follow the work when you are away from your PC.",
      targets: () => [find(".app-header .phone-toggle")],
    },
    {
      title: "Usage and settings",
      text: "This bar shows how much of your plan you have used. The gear opens Settings: skills, connectors, voice, your account and more.",
      targets: () => [find(".sidebar .ws-usage"), find(".sidebar .ws-gear")],
    },
    {
      title: "Need help?",
      text: "Send feedback tells us what went wrong, right from the app. And hormachuelos.com/status shows whether everything is working.",
      targets: () => [find(".app-header .feedback-btn")],
    },
  ];
}

let open = false;

/** Starts the tour, unless one is already showing. */
export function showWelcomeTour(handlers: TourHandlers): void {
  if (open) return;
  markSeen(SEEN_KEY);
  runTour({
    intro: {
      count: "WELCOME",
      title: "Welcome to Hormachuelos",
      text: "Here is a one-minute tour of the buttons that matter most. You can skip it at any time.",
      go: "Show me",
    },
    steps: tourSteps(handlers),
    outro: {
      count: "ALL SET",
      title: "You're ready!",
      text: "Try one of these ideas, or type your own:",
      go: "Start building",
      ideas: IDEAS.map((idea) => ({ label: idea, run: () => handlers.tryIdea(idea) })),
    },
    skip: "Skip the tour",
    onClose: handlers.onClose,
  });
}

export interface BoostTourHandlers {
  /** The open chat's message box, where /boost is typed. */
  composer: () => HTMLElement | null;
  /** The tour is gone, finished or skipped. */
  onClose: () => void;
}

/** The newest Boost card's part, so an older card higher up the chat is never lit. */
function lastBoost(selector: string): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>(selector)].filter((node) => node.offsetParent !== null);
  return all.length ? all[all.length - 1] : null;
}

/**
 * The Boost guide: shown once per PC when Boost first reaches an account
 * (main.ts decides when), with a Boost card already open in the chat, and
 * again from the card's "How it works". It lights the card's own parts.
 */
export function showBoostTour(handlers: BoostTourHandlers): void {
  if (open) return;
  markSeen(BOOST_SEEN_KEY);
  runTour({
    intro: {
      count: "NEW",
      title: "Boost your social media",
      text:
        "Get more followers, likes and views on Facebook, TikTok, Instagram and more, right inside the app. " +
        "Here is a 30-second look at how it works.",
      go: "Show me",
    },
    steps: [
      {
        title: "Your Balance pays for boosts",
        text:
          "Boosts are paid from your Balance. Top up opens a secure payment page in your browser. " +
          "Only you can order: the AI can never spend your Balance.",
        targets: () => [lastBoost(".boost-balance")],
        reveal: true,
      },
      {
        title: "Pick a platform",
        text: "Start with where you want to grow. Each platform lists its services, with our best sellers first.",
        targets: () => [lastBoost(".boost-tiles")],
        reveal: true,
      },
      {
        title: "Four quick steps",
        text:
          "Platform, then the service (followers, likes, views), then your link and how many, then a review. " +
          "Paste a public post or profile and you will see a preview before you pay.",
        targets: () => [lastBoost(".boost-progress")],
        reveal: true,
      },
      {
        title: "Follow your orders",
        text: "Open your account menu and pick Boosting to see every order, how far along it is, and to order again in one tap.",
        targets: () => [find(".sidebar .ws-account")],
      },
      {
        title: "Start one any time",
        text: 'Type /boost in any chat. Add words to jump ahead, like "/boost tiktok followers".',
        targets: () => [handlers.composer()],
      },
    ],
    outro: {
      count: "ALL SET",
      title: "Ready to grow",
      text: "Your Boost card is open in the chat. Pick a platform to begin.",
      go: "Start boosting",
    },
    skip: "Not now",
    onClose: handlers.onClose,
  });
}

/** One tour on screen: a welcome card, its steps, and a last card. */
function runTour(spec: TourSpec): void {
  if (open) return;
  open = true;
  const steps = spec.steps;
  // -1 is the welcome, steps.length is "You're ready".
  let index = -1;

  const root = el("div", "tour");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "tour-title");
  const hole = el("div", "tour-hole");
  hole.setAttribute("aria-hidden", "true");
  const card = el("div", "tour-card");
  const count = el("p", "tour-count");
  const title = el("h2", "tour-title");
  title.id = "tour-title";
  const text = el("p", "tour-text");
  text.setAttribute("aria-live", "polite");
  const extra = el("div", "tour-ideas");
  const actions = el("div", "tour-actions");
  card.append(count, title, text, extra, actions);
  root.append(hole, card);

  function button(label: string, className: string, onClick: () => void) {
    const node = el("button", className, label);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function place() {
    const step = steps[index];
    if (step?.reveal) step.targets()[0]?.scrollIntoView({ block: "center" });
    const area = step ? litArea(step.targets()) : null;
    root.classList.toggle("is-center", area === null);
    if (!area) {
      card.style.left = "";
      card.style.top = "";
      return;
    }
    hole.style.left = `${area.left - HOLE_PAD}px`;
    hole.style.top = `${area.top - HOLE_PAD}px`;
    hole.style.width = `${area.width + HOLE_PAD * 2}px`;
    hole.style.height = `${area.height + HOLE_PAD * 2}px`;

    // Below the control when it fits, else above, else beside it; kept on screen.
    const cardWidth = card.offsetWidth;
    const cardHeight = card.offsetHeight;
    const below = area.bottom + HOLE_PAD + CARD_GAP;
    const above = area.top - HOLE_PAD - CARD_GAP - cardHeight;
    let top: number;
    let left = area.left + area.width / 2 - cardWidth / 2;
    if (below + cardHeight <= window.innerHeight - EDGE) top = below;
    else if (above >= EDGE) top = above;
    else {
      top = area.top + area.height / 2 - cardHeight / 2;
      left = area.right + HOLE_PAD + CARD_GAP;
      if (left + cardWidth > window.innerWidth - EDGE) left = area.left - HOLE_PAD - CARD_GAP - cardWidth;
    }
    card.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - cardWidth))}px`;
    card.style.top = `${Math.max(EDGE, Math.min(top, window.innerHeight - EDGE - cardHeight))}px`;
  }

  function show(next: number) {
    index = next;
    // The accent line on the card's top: empty on the welcome, full on the last card.
    card.style.setProperty("--tour-progress", String(Math.max(0, Math.min(1, (index + 1) / (steps.length + 1)))));
    extra.replaceChildren();
    actions.replaceChildren();
    let first: HTMLButtonElement;
    if (index < 0) {
      count.textContent = spec.intro.count;
      title.textContent = spec.intro.title;
      text.textContent = spec.intro.text;
      first = button(spec.intro.go, "tour-next", () => show(0));
      actions.append(button(spec.skip, "tour-skip", finish), first);
    } else if (index >= steps.length) {
      count.textContent = spec.outro.count;
      title.textContent = spec.outro.title;
      text.textContent = spec.outro.text;
      for (const idea of spec.outro.ideas ?? []) {
        extra.append(
          button(idea.label, "tour-idea", () => {
            finish();
            idea.run();
          })
        );
      }
      first = button(spec.outro.go, "tour-next", finish);
      actions.append(button("Back", "tour-back", () => show(steps.length - 1)), first);
    } else {
      const step = steps[index];
      count.textContent = `Step ${index + 1} of ${steps.length}`;
      title.textContent = step.title;
      text.textContent = step.text;
      first = button(index === steps.length - 1 ? "Finish" : "Next", "tour-next", () => show(index + 1));
      actions.append(button(spec.skip, "tour-skip", finish), button("Back", "tour-back", () => show(index - 1)), first);
    }
    place();
    first.focus();
  }

  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    open = false;
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", place);
    root.classList.remove("is-in");
    window.setTimeout(() => root.remove(), 220);
    spec.onClose();
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === "Escape") finish();
    else if (event.key === "ArrowRight" && index < steps.length) show(index + 1);
    else if (event.key === "ArrowLeft" && index >= 0) show(index - 1);
    else if (event.key === "Tab") {
      // Keep the keyboard inside the card while the app is dimmed.
      const buttons = [...card.querySelectorAll("button")];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const to = (at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[to]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  window.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", place);
  document.body.appendChild(root);
  show(-1);
  requestAnimationFrame(() => root.classList.add("is-in"));
}
