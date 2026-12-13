/**
 * The "Activate full power" question.
 *
 * Shown when the agent asks for full power (its `request_full_power` tool),
 * which it is only offered while computer use is limited to the preview
 * window: the user asked for something outside the software - their own
 * browser and logins, another app, the desktop - and this is where they turn
 * it on. It is a question card docked above the chatbox of the chat that
 * asked (ask-popup.ts), like every other question from a run, with the
 * agent's reason on top so the user sees what it is for.
 */

import "./ask-card.css";
import { askCardOnScreen, dockAskCard } from "./ask-popup";
import { CONTROL_ASKER, CONTROL_ASKING, STOP_KEY, SYSTEM_NAME } from "../platform";

export interface FullPowerCardHandlers {
  /** What the agent wants to do outside the software, in its own words. */
  reason: string;
  /** The composer of the chat that asked; the card docks above it. */
  anchor?: HTMLElement | null;
  /** The user chose Activate: run the unlock (Windows asks for consent). */
  onActivate: () => Promise<{ status: string; message?: string }>;
  /** The popup is finished with; `activated` is what was chosen. */
  onClose: (activated: boolean) => void;
}

function paragraph(text: string, extra = ""): HTMLParagraphElement {
  const node = document.createElement("p");
  node.className = extra ? `ask-message ${extra}` : "ask-message";
  node.textContent = text;
  return node;
}

/**
 * The reason as one sentence, "To ...": no line breaks, a sentence's length at
 * most. The agent writes it as what it needs to do ("sign in to Expo...").
 */
function cleanReason(reason: string): string {
  let flat = reason.replace(/\s+/g, " ").trim().replace(/^to\s+/i, "").replace(/[.\s]+$/, "");
  if (!flat) return "";
  if (flat.length > 150) flat = `${flat.slice(0, 147).trimEnd()}...`;
  return `To ${flat}${flat.endsWith("...") ? "" : "."}`;
}

export function showFullPowerCard(handlers: FullPowerCardHandlers): HTMLElement {
  const dock = dockAskCard(handlers.anchor);
  const card = dock.card;
  card.classList.add("full-power-ask");
  card.setAttribute("aria-label", "Full power");

  const title = document.createElement("div");
  title.className = "ask-title";
  title.textContent = `Let the AI use your whole ${SYSTEM_NAME}?`;
  card.appendChild(title);

  const reason = cleanReason(handlers.reason);
  if (reason) card.appendChild(paragraph(reason, "full-power-why"));
  card.appendChild(paragraph(`Your own browser, apps and files. Press ${STOP_KEY} to stop it any time.`));

  const note = document.createElement("p");
  note.className = "ask-hint full-power-note";
  note.setAttribute("aria-live", "polite");
  card.appendChild(note);

  const later = document.createElement("button");
  later.type = "button";
  later.className = "btn secondary";
  later.textContent = "Not now";

  const activate = document.createElement("button");
  activate.type = "button";
  activate.className = "btn primary";
  activate.textContent = "Allow";

  const actions = document.createElement("div");
  actions.className = "ask-actions";
  actions.append(later, activate);
  card.appendChild(actions);

  let finished = false;
  const finish = (activated: boolean) => {
    if (finished) return;
    finished = true;
    document.removeEventListener("keydown", onKey, true);
    dock.remove();
    handlers.onClose(activated);
  };

  // Only the card the user can see answers Escape; one waiting in a chat that
  // is off screen stays put.
  function onKey(event: KeyboardEvent) {
    if (event.key !== "Escape" || activate.disabled || !askCardOnScreen(card)) return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  }

  later.addEventListener("click", () => finish(false));

  activate.addEventListener("click", () => {
    activate.disabled = true;
    later.disabled = true;
    note.classList.remove("error");
    note.textContent = CONTROL_ASKING;
    const retry = () => {
      activate.disabled = false;
      later.disabled = false;
    };
    void handlers
      .onActivate()
      .then((result) => {
        if (result.status === "on") {
          note.textContent = "Full power is on. Continuing your request...";
          window.setTimeout(() => finish(true), 900);
          return;
        }
        if (result.status === "restarting") {
          note.textContent = "Restarting with full power - your request continues after.";
          return;
        }
        if (result.status === "declined") {
          note.textContent = "Windows did not give consent, so nothing changed.";
        } else {
          note.textContent = result.message ?? `${CONTROL_ASKER} could not finish that.`;
          note.classList.add("error");
        }
        retry();
      })
      .catch((error: unknown) => {
        note.textContent = `${CONTROL_ASKER} could not finish that: ${String(error)}`;
        note.classList.add("error");
        retry();
      });
  });

  document.addEventListener("keydown", onKey, true);
  if (askCardOnScreen(card)) activate.focus();
  return card;
}
