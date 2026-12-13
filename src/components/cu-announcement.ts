/**
 * The welcome announcement for computer use, shown once to a new install.
 *
 * One subject only: what computer use is and how it works here, on the
 * website's own sketch paper. "Try computer use" hands a ready-made errand to
 * the AI - open Chrome, go to the website, play the tour - so the first run is
 * something the user can watch rather than read about.
 *
 * Driving the real browser needs full potential. If it is not on yet, the
 * button asks Windows for it first (the same consent the full
 * potential card asks for); the host decides what happens next through
 * `onTry`, including the restart that consent can bring.
 */

import bgUrl from "../assets/cu-announce-bg.jpg";
import { CONTROL_CONSENT, CONTROL_SIGN, IS_WINDOWS, STOP_KEY } from "../platform";

/** The errand "Try computer use" sends, word for word. */
export const TRY_COMPUTER_USE_PROMPT =
  'Use computer use skill and open google chrome and search for Hormachuelos.com and play the video "THE 23-SECOND TOUR".';

/** Remembers that this install has seen the announcement. */
const SEEN_KEY = "horma-cu-announcement-seen-v1";

export function announcementSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) !== null;
  } catch {
    // Storage blocked: never nag on every launch.
    return true;
  }
}

function markSeen() {
  try {
    window.localStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch {
    /* nothing to remember with */
  }
}

export interface AnnouncementHandlers {
  /**
   * The user wants to try it. Resolves with what to tell them when the errand
   * could not start (Windows said no), or null once it is on its way.
   */
  onTry: () => Promise<{ note: string; fallbackLabel: string } | null>;
  /** Try again without full potential: the preview window does the errand. */
  onTryInPreview: () => void;
  /** The announcement is gone, whichever way it was closed. */
  onClose: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** One "how it works" row: a doodled number and a sentence. */
function step(n: number, title: string, text: string): HTMLElement {
  const row = el("li", "cu-step");
  row.appendChild(el("span", "cu-step-n", String(n)));
  const words = el("div", "cu-step-words");
  words.appendChild(el("strong", "cu-step-title", title));
  words.appendChild(el("span", "cu-step-text", text));
  row.appendChild(words);
  return row;
}

export function showComputerUseAnnouncement(handlers: AnnouncementHandlers): HTMLElement {
  markSeen();
  const root = el("div", "cu-announce-overlay");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Computer use");

  const card = el("div", "cu-announce");
  card.style.setProperty("--cu-bg", `url("${bgUrl}")`);

  const close = el("button", "cu-announce-close");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

  const kicker = el("p", "cu-announce-kicker", "NEW · LET THE AI USE YOUR PC");
  const title = el("h2", "cu-announce-title", "Computer use");
  const lede = el(
    "p",
    "cu-announce-lede",
    "Hormachuelos can work on your computer the way you do: it looks at the screen, moves the real mouse, clicks and types in your own apps."
  );

  const steps = el("ol", "cu-steps");
  steps.append(
    step(1, "Just ask", "In any chat, say what you want done - “open Chrome and find…”, “fill in this form”, “set up my router”."),
    step(2, "It sees, then acts", "It takes a look at your screen, finds the right button, and clicks and types - step by step, checking as it goes."),
    step(3, "You stay in charge", `${CONTROL_SIGN}. Press ${STOP_KEY} to stop it at once - moving or clicking your mouse does not interrupt it.`),
    step(4, "Your permission", `${IS_WINDOWS ? "Each time the app starts, Windows asks you to allow it." : CONTROL_CONSENT} Say no and it simply stays inside the app's preview window.`)
  );

  const actions = el("div", "cu-announce-actions");
  const tryBtn = el("button", "cu-announce-try", "Try computer use");
  tryBtn.type = "button";
  const later = el("button", "cu-announce-later", "Maybe later");
  later.type = "button";
  actions.append(tryBtn, later);

  const note = el(
    "p",
    "cu-announce-note",
    "Try it: the AI opens Chrome, goes to hormachuelos.com and plays the 23-second tour."
  );

  card.append(close, kicker, title, lede, steps, actions, note);
  root.appendChild(card);

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    window.removeEventListener("keydown", onKey, true);
    root.classList.remove("is-in");
    window.setTimeout(() => root.remove(), 220);
    handlers.onClose();
  };
  function onKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish();
    }
  }

  close.addEventListener("click", finish);
  later.addEventListener("click", finish);
  root.addEventListener("mousedown", (event) => {
    if (event.target === root) finish();
  });

  let fallback = false;
  tryBtn.addEventListener("click", () => {
    if (fallback) {
      finish();
      handlers.onTryInPreview();
      return;
    }
    tryBtn.disabled = true;
    later.disabled = true;
    note.classList.remove("error");
    note.textContent = "Getting computer use ready…";
    void handlers
      .onTry()
      .then((problem) => {
        if (!problem) {
          finish();
          return;
        }
        // Windows said no (or could not finish): offer the preview window.
        note.textContent = problem.note;
        note.classList.add("error");
        tryBtn.textContent = problem.fallbackLabel;
        fallback = true;
        tryBtn.disabled = false;
        later.disabled = false;
      })
      .catch((error: unknown) => {
        note.textContent = `That did not start: ${String(error)}`;
        note.classList.add("error");
        tryBtn.disabled = false;
        later.disabled = false;
      });
  });

  window.addEventListener("keydown", onKey, true);
  document.body.appendChild(root);
  requestAnimationFrame(() => root.classList.add("is-in"));
  tryBtn.focus();
  return root;
}
