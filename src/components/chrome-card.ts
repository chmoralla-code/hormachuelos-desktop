/**
 * The "Add HORMACHUELOS to Chrome" popup.
 *
 * Shown while a step of the AI's in the user's own Chrome waits for the
 * extension (chrome.rs `link_or_wait`, the `chrome-needed` event). Without the
 * extension, the button opens its store page in Chrome; with it added but
 * asleep, it opens Chrome, which wakes it. Once it connects, the waiting step
 * goes on by itself and this closes. Chrome only installs an extension the
 * user adds, so this is the shortest honest way there.
 * It wears the full-power card's look (control-card in app.css).
 */

export interface ChromeCardHandlers {
  /** Whether the extension is already in one of the user's Chrome profiles. */
  added: boolean;
  /** The button: the store page (not added) or Chrome itself (added). */
  onOpen: () => Promise<void>;
  /** "Not now" or Esc: the waiting steps give up. */
  onSkip: () => void;
}

export interface ChromeCard {
  /** The wait ended: connected says the extension is in, so the request goes on. */
  finish: (connected: boolean) => void;
}

function paragraph(text: string): HTMLParagraphElement {
  const node = document.createElement("p");
  node.textContent = text;
  return node;
}

/** What the card says: adding the extension, or waking the one already added. */
function wording(added: boolean) {
  return added
    ? {
        title: "Connect HORMACHUELOS in Chrome",
        lines: [
          "The AI wants to work in your own Chrome, where you are already signed in. HORMACHUELOS is added there, but it is not connected right now.",
          "Click Open Chrome below. If it does not connect within a few seconds, click the HORMACHUELOS button in Chrome's toolbar once (it may sit under the puzzle-piece icon). Your request carries on by itself.",
        ],
        button: "Open Chrome",
        opening: "Opening Chrome...",
        opened: "Waiting for Chrome... if nothing happens, click the HORMACHUELOS button in its toolbar.",
      }
    : {
        title: "Add HORMACHUELOS to Chrome",
        lines: [
          "The AI wants to work in your own Chrome, where you are already signed in. That takes the free HORMACHUELOS extension, added once.",
          "Click Add to Chrome below. In the page that opens, click Add to Chrome, then Add extension. Your request carries on by itself as soon as it connects.",
        ],
        button: "Add to Chrome",
        opening: "Opening the Chrome Web Store...",
        opened: "Waiting for Chrome... add the extension there, then come back.",
      };
}

export function showChromeCard(handlers: ChromeCardHandlers): ChromeCard {
  const words = wording(handlers.added);
  const root = document.createElement("div");
  root.className = "control-card-overlay";

  const card = document.createElement("div");
  card.className = "control-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "chrome-card-title");

  const title = document.createElement("h2");
  title.className = "control-card-title";
  title.id = "chrome-card-title";
  title.textContent = words.title;
  card.appendChild(title);

  const body = document.createElement("div");
  body.className = "control-card-body";
  body.append(...words.lines.map(paragraph));
  card.appendChild(body);

  const actions = document.createElement("div");
  actions.className = "control-card-actions";
  const open = document.createElement("button");
  open.type = "button";
  open.className = "control-card-primary";
  open.textContent = words.button;
  const later = document.createElement("button");
  later.type = "button";
  later.className = "control-card-secondary";
  later.textContent = "Not now";
  actions.append(open, later);
  card.appendChild(actions);

  const note = document.createElement("div");
  note.className = "control-card-note";
  note.setAttribute("role", "status");
  note.textContent = "Waiting for Chrome...";
  card.appendChild(note);

  root.appendChild(card);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKey, true);
    root.remove();
  };
  const skip = () => {
    if (closed) return;
    close();
    handlers.onSkip();
  };

  function onKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      skip();
    }
  }

  later.addEventListener("click", skip);
  // No click-outside close: the card covers the window, and after "Open Chrome"
  // the click that brings this window back lands on it. That read as "Not now"
  // and sent the AI to the pane (Nov 7).
  open.addEventListener("click", () => {
    note.classList.remove("error");
    note.textContent = words.opening;
    void handlers
      .onOpen()
      .then(() => {
        note.textContent = words.opened;
      })
      .catch((error: unknown) => {
        note.textContent = `Could not open Chrome: ${String(error)}`;
        note.classList.add("error");
      });
  });

  window.addEventListener("keydown", onKey, true);
  document.body.appendChild(root);
  open.focus();

  return {
    finish: (connected: boolean) => {
      if (closed) return;
      if (!connected) {
        close();
        return;
      }
      open.disabled = true;
      later.disabled = true;
      note.classList.remove("error");
      note.textContent = "Chrome is connected. Carrying on with your request...";
      window.setTimeout(close, 1200);
    },
  };
}
