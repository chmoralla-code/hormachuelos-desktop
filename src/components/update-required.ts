/**
 * "Update required": shown at launch when this copy is older than the oldest
 * version the account server still supports (admin_settings.min_app_version,
 * read through app_min_version()).
 *
 * New house names, usage fixes and routing changes reach a client only with
 * the app that knows them; on Oct 10, 46 of 57 active paying clients were on
 * builds too old to show Haiku 5.5 although their account had it. The
 * header's small Update pill is easy to ignore, so this card says why the
 * update matters and puts the button in the middle of the screen. "Later"
 * closes it for this session; it comes back at the next launch.
 */

import bgUrl from "../assets/cu-announce-bg.jpg";

export interface UpdateRequiredHandlers {
  /** Start the update: the same flow as the header's Update pill. */
  onUpdate: () => void;
  /** The card is gone, whichever way it was closed. */
  onClose: () => void;
}

/** True when `current` is older than `minimum` ("0.2.57" < "0.2.66"). */
export function isOlderThan(current: string, minimum: string): boolean {
  const parse = (version: string) =>
    version
      .trim()
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(current);
  const b = parse(minimum);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function showUpdateRequired(
  current: string,
  minimum: string,
  handlers: UpdateRequiredHandlers
): HTMLElement {
  const root = el("div", "cu-announce-overlay");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Update required");

  const card = el("div", "cu-announce");
  card.style.setProperty("--cu-bg", `url("${bgUrl}")`);

  const close = el("button", "cu-announce-close");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';

  const kicker = el("p", "cu-announce-kicker", "UPDATE REQUIRED");
  const title = el("h2", "cu-announce-title", "Please update HORMACHUELOS");
  const lede = el(
    "p",
    "cu-announce-lede",
    `You're on version ${current}. Version ${minimum} or newer is needed for the latest models on your account, accurate usage and the newest fixes. It takes about a minute, and your chats, projects and files stay exactly as they are.`
  );

  const actions = el("div", "cu-announce-actions");
  const update = el("button", "cu-announce-try", "Update now");
  update.type = "button";
  const later = el("button", "cu-announce-later", "Later");
  later.type = "button";
  actions.append(update, later);

  const note = el(
    "p",
    "cu-announce-note",
    "You can also update any time from the green Update button at the top of the app."
  );

  card.append(close, kicker, title, lede, actions, note);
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
  update.addEventListener("click", () => {
    handlers.onUpdate();
    finish();
  });

  window.addEventListener("keydown", onKey, true);
  document.body.appendChild(root);
  requestAnimationFrame(() => root.classList.add("is-in"));
  update.focus();
  return root;
}
