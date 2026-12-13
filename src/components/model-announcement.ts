/**
 * The announcement for a new shelf model, shown once per install.
 *
 * Same sketch-paper world as the computer-use welcome: one card on launch,
 * remembered by its own key so every update's news is seen exactly once.
 * The picture is the model picker with the new name already picked, and the
 * primary button does what the picture shows - it switches the current chat
 * (and the saved default) to the new model.
 */

import bgUrl from "../assets/cu-announce-bg.jpg";
import shotUrl from "../assets/haiku-5-5-screen.jpg";

/** Remembers that this install has seen this announcement. */
const SEEN_KEY = "horma-model-news-haiku-5-5-v1";

/** The alias this announcement sells; the picker id, not the display name. */
export const ANNOUNCED_MODEL = "claude-haiku-5-5-house";

export function modelAnnouncementSeen(): boolean {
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

export interface ModelAnnouncementHandlers {
  /** The user wants the new model now: switch the chat and the default. */
  onUse: () => void;
  /** The announcement is gone, whichever way it was closed. */
  onClose: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function showModelAnnouncement(handlers: ModelAnnouncementHandlers): HTMLElement {
  markSeen();
  const root = el("div", "cu-announce-overlay");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Haiku 5.5");

  const card = el("div", "cu-announce");
  card.style.setProperty("--cu-bg", `url("${bgUrl}")`);

  const close = el("button", "cu-announce-close");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

  const kicker = el("p", "cu-announce-kicker", "NEW · MODEL");
  const title = el("h2", "cu-announce-title", "Haiku 5.5");
  const lede = el(
    "p",
    "cu-announce-lede",
    "Now on every plan - Anthropic's newest Claude, live in your model picker today. Pick it like any other model."
  );

  const shot = document.createElement("img");
  shot.className = "model-announce-shot";
  shot.src = shotUrl;
  shot.alt = "The model picker with Haiku 5.5 selected";

  const actions = el("div", "cu-announce-actions");
  const useBtn = el("button", "cu-announce-try", "Use Haiku 5.5");
  useBtn.type = "button";
  const later = el("button", "cu-announce-later", "Maybe later");
  later.type = "button";
  actions.append(useBtn, later);

  const note = el(
    "p",
    "cu-announce-note",
    "Find it any time in the model picker, in the Anthropic group."
  );

  card.append(close, kicker, title, lede, shot, actions, note);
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

  useBtn.addEventListener("click", () => {
    handlers.onUse();
    finish();
  });

  window.addEventListener("keydown", onKey, true);
  document.body.appendChild(root);
  requestAnimationFrame(() => root.classList.add("is-in"));
  useBtn.focus();
  return root;
}
