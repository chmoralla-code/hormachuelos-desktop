import type { Chat } from "./chat";

/**
 * Esc stops the running chat, as the Stop button does.
 *
 * Esc already has jobs of its own: it closes dialogs, menus and the picture
 * and diagram viewers, puts away the composer's suggestion and command list,
 * and ends an edit in a field. Those keep it. A press stops a run only when it
 * closed nothing on its way through: no handler took the key, no dialog was
 * up when it went down, and nothing on screen opened or shut while the other
 * handlers had it - a viewer that shuts without saying so still counts as
 * having used it. So with something open, the first Esc puts it away and the
 * next one stops the run.
 */
export function installEscToStop(chatToStop: () => Chat | null): void {
  // Started as the key goes down, read once every other handler has had it.
  const changes = new MutationObserver(() => {});
  let dialogWasOpen = false;

  // Capture on window runs before every other handler sees the key.
  window.addEventListener(
    "keydown",
    (event) => {
      if (!plainEscape(event)) return;
      dialogWasOpen = dialogOnScreen();
      changes.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        attributeFilter: ["class", "hidden", "open", "style", "aria-hidden"]
      });
    },
    true
  );

  // Bubbling on window runs after all of them.
  window.addEventListener("keydown", (event) => {
    if (!plainEscape(event)) return;
    const closedSomething = changes.takeRecords().some(changedOnScreen);
    changes.disconnect();
    if (event.defaultPrevented || dialogWasOpen || closedSomething) return;
    if (editingOutsideAChat(document.activeElement)) return;
    if (chatToStop()?.requestStop()) event.preventDefault();
  });
}

function plainEscape(event: KeyboardEvent): boolean {
  return (
    event.key === "Escape" &&
    !event.repeat &&
    !event.isComposing &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

/** A dialog or viewer on screen: Esc is its to close. Hidden ones do not count. */
function dialogOnScreen(): boolean {
  const open = document.querySelectorAll('[role="dialog"], [aria-modal="true"], .modal-overlay, .image-lightbox');
  for (const element of open) {
    if (element.getClientRects().length > 0) return true;
  }
  return false;
}

/**
 * Whether a change is something opening or shutting. A menu that re-adds the
 * class it already has, on every Esc whether open or not, changed nothing.
 */
function changedOnScreen(record: MutationRecord): boolean {
  if (record.type === "childList") return record.addedNodes.length > 0 || record.removedNodes.length > 0;
  const element = record.target as Element;
  return record.attributeName !== null && record.oldValue !== element.getAttribute(record.attributeName);
}

/** Typing in a field that is not a chat's: there Esc ends the edit, not the run. */
function editingOutsideAChat(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  const editable = element.isContentEditable || element.matches("input, textarea, select");
  return editable && element.closest(".chat") === null;
}
