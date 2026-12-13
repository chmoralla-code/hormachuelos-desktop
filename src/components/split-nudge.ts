import "./split-nudge.css";

/**
 * A quiet nudge above the chatbox when a client keeps flipping between
 * sessions. It offers to show the two they are juggling side by side. The
 * client answers once: Split arranges them, No dismisses and the nudge stays
 * away for a good while. It never steals the caret or blocks typing.
 */

export interface SplitNudgeActions {
  /** Where to place the nudge: it is inserted just above this composer. */
  composer: HTMLElement;
  onSplit: () => void;
  onDismiss: () => void;
}

let current: HTMLElement | null = null;

/** Take down the nudge if one is showing. */
export function hideSplitNudge() {
  current?.remove();
  current = null;
}

export function showSplitNudge(actions: SplitNudgeActions) {
  hideSplitNudge();
  const parent = actions.composer.parentElement;
  if (!parent) return;

  const box = document.createElement("div");
  box.className = "split-nudge";
  box.setAttribute("role", "status");

  const text = document.createElement("span");
  text.className = "split-nudge-text";
  text.textContent = "Looks like you're jumping between a few sessions. Want to put them side by side?";

  const buttons = document.createElement("div");
  buttons.className = "split-nudge-buttons";

  const split = document.createElement("button");
  split.type = "button";
  split.className = "split-nudge-btn primary";
  split.textContent = "Split";
  split.addEventListener("click", () => {
    hideSplitNudge();
    actions.onSplit();
  });

  const no = document.createElement("button");
  no.type = "button";
  no.className = "split-nudge-btn";
  no.textContent = "No";
  no.addEventListener("click", () => {
    hideSplitNudge();
    actions.onDismiss();
  });

  buttons.append(split, no);
  box.append(text, buttons);
  parent.insertBefore(box, actions.composer);
  current = box;
}
