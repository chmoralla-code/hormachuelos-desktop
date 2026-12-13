/**
 * The dock every question card shares: instead of a modal dropped over the
 * window, a small card sits in the chat column directly above a chat's
 * composer, aligned with it.
 *
 * The caller names the composer to dock above. That composer is trusted even
 * when its chat is not the one on screen: a background chat keeps its node out
 * of the document, and the card waits inside it - it appears the moment the
 * chat is shown again, with a marker in the sidebar meanwhile, instead of
 * docking onto whichever chat happens to be visible. Only a caller with no
 * anchor at all falls back to the first visible composer, and with nothing
 * visible the card floats near the bottom of the window - a run waiting on an
 * answer is never left with nothing to click.
 */
export interface AskDock {
  /** The card the dialog fills. */
  card: HTMLElement;
  /** Take the docked card down. */
  remove: () => void;
}

export function dockAskCard(anchor?: HTMLElement | null): AskDock {
  const target = anchor ?? visibleComposer();

  const slot = document.createElement("div");
  slot.className = "ask-slot";
  const card = document.createElement("div");
  card.className = "ask-card";
  card.setAttribute("role", "dialog");
  slot.appendChild(card);

  const host = target?.parentElement ?? null;
  if (target && host) {
    host.insertBefore(slot, target);
  } else {
    slot.classList.add("ask-floating");
    document.body.appendChild(slot);
  }

  return { card, remove: () => slot.remove() };
}

/** The first composer actually on screen; the main chat's when it is visible. */
function visibleComposer(): HTMLElement | null {
  for (const box of document.querySelectorAll<HTMLElement>(".composer")) {
    if (box.isConnected && box.offsetParent !== null) return box;
  }
  return null;
}

/**
 * True while the card is actually on screen. A background chat's card lives in
 * a node that is out of the document, so keys pressed in the visible chat -
 * Escape in particular - must not settle a question the user cannot see.
 */
export function askCardOnScreen(card: HTMLElement): boolean {
  return card.isConnected && card.getClientRects().length > 0;
}
