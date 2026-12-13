import type { PiUiAnswer, PiUiRequest } from "../ipc";
import { askCardOnScreen, dockAskCard } from "./ask-popup";

/**
 * One question from a delegated run, drawn on a card docked above the chatbox.
 *
 * The engine walks a questionnaire through its dialog primitives; each one
 * arrives here as a request. Resolves with the answer to send back: a value,
 * a confirmation, or a cancellation when the user skips it.
 */
export function askUser(request: PiUiRequest, anchor?: HTMLElement | null): Promise<PiUiAnswer> {
  return new Promise((resolve) => {
    const dock = dockAskCard(anchor);
    const card = dock.card;

    const title = document.createElement("div");
    title.className = "ask-title";
    title.textContent = request.title?.trim() || "A question from the running task";
    card.appendChild(title);

    let answered = false;
    let timer: number | undefined;

    const finish = (answer: PiUiAnswer) => {
      if (answered) return;
      answered = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey, true);
      dock.remove();
      resolve(answer);
    };
    const onKey = (event: KeyboardEvent) => {
      // Only the card the user can actually see answers to Escape; a card
      // waiting inside a chat that is off screen stays put.
      if (event.key !== "Escape" || !askCardOnScreen(card)) return;
      event.preventDefault();
      finish({ cancelled: true });
    };

    const messageText = request.message?.trim();
    if (messageText && request.method !== "select") {
      const message = document.createElement("p");
      message.className = "ask-message";
      message.textContent = messageText;
      card.appendChild(message);
    }

    const button = (label: string, className: string, onClick: () => void) => {
      const element = document.createElement("button");
      element.className = `btn ${className}`;
      element.textContent = label;
      element.addEventListener("click", onClick);
      return element;
    };

    const actions = (...buttons: HTMLButtonElement[]) => {
      const row = document.createElement("div");
      row.className = "ask-actions";
      row.append(...buttons);
      card.appendChild(row);
    };

    if (request.method === "select") {
      const list = document.createElement("div");
      list.className = "ask-options";
      for (const option of request.options ?? []) {
        const choice = document.createElement("button");
        choice.className = "ask-option";
        choice.textContent = option;
        choice.addEventListener("click", () => finish({ value: option }));
        list.appendChild(choice);
      }
      card.appendChild(list);
      actions(button("Skip", "secondary", () => finish({ cancelled: true })));
    } else if (request.method === "confirm") {
      actions(
        button("No", "secondary", () => finish({ confirmed: false })),
        button("Yes", "primary", () => finish({ confirmed: true }))
      );
    } else if (request.method === "editor") {
      const area = document.createElement("textarea");
      area.className = "text-input ask-editor";
      area.value = request.prefill ?? "";
      card.appendChild(area);
      actions(
        button("Cancel", "secondary", () => finish({ cancelled: true })),
        button("Save", "primary", () => finish({ value: area.value }))
      );
    } else {
      const input = document.createElement("input");
      input.className = "text-input ask-input";
      input.type = "text";
      input.placeholder = request.placeholder ?? "";
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish({ value: input.value });
        }
      });
      card.appendChild(input);
      actions(
        button("Cancel", "secondary", () => finish({ cancelled: true })),
        button("Send", "primary", () => finish({ value: input.value }))
      );
    }

    document.addEventListener("keydown", onKey, true);

    // Focus the first thing the user is expected to use: the first option,
    // the text field, or the affirmative button.
    card
      .querySelector<HTMLElement>(".ask-option, .ask-input, .ask-editor, .btn.primary")
      ?.focus();

    // A timed question is auto-resolved by the engine itself; closing here
    // keeps a stale card from sitting on screen after the run moved on.
    if (request.timeoutMs && request.timeoutMs > 0) {
      timer = window.setTimeout(() => finish({ cancelled: true }), request.timeoutMs);
    }
  });
}
