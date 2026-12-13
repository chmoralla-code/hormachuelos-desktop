/**
 * The one-time "Computer use: full potential?" card.
 *
 * Shown exactly once, on the first launch after the update that brought full
 * potential to the app. It is the only place the user is asked for the Windows
 * consent that lets the agent use the whole PC; answering No changes nothing
 * (computer use stays inside the preview window) and the question is never
 * asked again - Settings keeps the switch.
 *
 * The look is the client's own card: a frosted white panel over a blue sky,
 * a rose title, dark body text, and two teal answers. No engine words, no
 * permission jargon.
 */

import { CONTROL_ASKER, CONTROL_ASKING, CONTROL_CONSENT, CONTROL_SIGN, STOP_KEY, SYSTEM_NAME } from "../platform";

export interface ControlCardHandlers {
  /** The user chose full potential: run the one-time unlock. */
  onEnable: () => Promise<{ status: string; message?: string }>;
  /** The card is finished with; `enabled` is what was chosen. */
  onClose: (enabled: boolean) => void;
}

function paragraph(text: string): HTMLParagraphElement {
  const node = document.createElement("p");
  node.textContent = text;
  return node;
}

export function showControlCard(handlers: ControlCardHandlers): HTMLElement {
  const root = document.createElement("div");
  root.className = "control-card-overlay";

  const card = document.createElement("div");
  card.className = "control-card";

  const title = document.createElement("h2");
  title.className = "control-card-title";
  title.textContent = "Computer use: full potential?";
  card.appendChild(title);

  const body = document.createElement("div");
  body.className = "control-card-body";
  body.appendChild(
    paragraph(
      `Right now computer use stays inside the software: the agent works the preview window and nothing else on this ${SYSTEM_NAME}. Full potential lets it use the machine the way you would - it moves the real pointer, clicks, and types in your own apps.`
    )
  );
  body.appendChild(
    paragraph(
      `${CONTROL_CONSENT} ${CONTROL_SIGN}, and pressing ${STOP_KEY} on the keyboard stops it at once. Moving or clicking your mouse does not interrupt it - only ${STOP_KEY} does.`
    )
  );
  body.appendChild(
    paragraph(
      "Choose No and nothing changes: computer use stays inside the preview window. You can turn full potential on later in Settings."
    )
  );
  card.appendChild(body);

  const actions = document.createElement("div");
  actions.className = "control-card-actions";

  const enable = document.createElement("button");
  enable.type = "button";
  enable.className = "control-card-primary";
  enable.textContent = "Enable Computer use full potential";

  const keep = document.createElement("button");
  keep.type = "button";
  keep.className = "control-card-secondary";
  keep.textContent = "No, keep the preview window";

  actions.appendChild(enable);
  actions.appendChild(keep);
  card.appendChild(actions);

  const note = document.createElement("div");
  note.className = "control-card-note";
  card.appendChild(note);

  root.appendChild(card);

  let finished = false;
  const finish = (enabled: boolean) => {
    if (finished) return;
    finished = true;
    window.removeEventListener("keydown", onKey, true);
    root.remove();
    handlers.onClose(enabled);
  };

  function onKey(event: KeyboardEvent) {
    // Escape is the same answer as the lighter teal button.
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  }

  keep.addEventListener("click", () => finish(false));
  root.addEventListener("mousedown", (event) => {
    if (event.target === root) finish(false);
  });

  enable.addEventListener("click", () => {
    enable.disabled = true;
    keep.disabled = true;
    note.classList.remove("error");
    note.textContent = CONTROL_ASKING;
    void handlers
      .onEnable()
      .then((result) => {
        if (result.status === "on") {
          note.textContent = "Full potential is on.";
          window.setTimeout(() => finish(true), 900);
          return;
        }
        if (result.status === "restarting") {
          note.textContent = "Restarting with full potential...";
          return;
        }
        if (result.status === "declined") {
          note.textContent = "Windows did not give consent, so nothing changed.";
        } else {
          note.textContent = result.message ?? `${CONTROL_ASKER} could not finish that.`;
          note.classList.add("error");
        }
        enable.disabled = false;
        keep.disabled = false;
      })
      .catch((error: unknown) => {
        note.textContent = `${CONTROL_ASKER} could not finish that: ${String(error)}`;
        note.classList.add("error");
        enable.disabled = false;
        keep.disabled = false;
      });
  });

  window.addEventListener("keydown", onKey, true);
  document.body.appendChild(root);
  enable.focus();
  return root;
}
