import { icon } from "./icons";
import "./rich-menu.css";

/** One line of a menu: an action, a section heading, a divider, or a control of the caller's own. */
export type RichMenuEntry =
  | {
      label: string;
      run: () => void;
      /** A quieter second line under the label. */
      detail?: string;
      icon?: string;
      /** A letter on a small tile where the icon goes, for a name with no logo. */
      badge?: string;
      /** A switch on the right showing this state; a click flips it, runs, and leaves the menu open. */
      toggle?: boolean;
      /** A word on the right in the action colour ("Connect"). */
      action?: string;
      /** A CSS colour drawn as a dot where the icon goes, for colour picks. */
      swatch?: string;
      /** A maker's logo where the icon goes: this app's own markup (providerMark), never page text. */
      mark?: string;
      /** A shortcut shown on the right, e.g. "Ctrl + Alt + G". */
      kbd?: string;
      /** A tick on the right: the option in force. */
      checked?: boolean;
      /** Red: something that removes. */
      danger?: boolean;
      disabled?: boolean;
    }
  | { heading: string }
  | { divider: true }
  /** Placed as it is; its buttons join the arrow-key walk and a click in it keeps the menu open. */
  | { node: HTMLElement };

let open: { node: HTMLElement; close: (returnFocus?: boolean) => void } | null = null;

/** The button whose press has just closed its own menu, and until when: the
 *  click that follows that press must not open the menu again, or a second
 *  click on the button could never close it. */
let justClosedBy: { anchor: HTMLElement; until: number } | null = null;

/** Close whichever menu is open. */
export function closeRichMenu() {
  open?.close(false);
}

/**
 * A small floating menu: icons on the left, a tick or a shortcut on the right,
 * headings between groups. Opens at `x, y` (kept on screen), closes on a pick,
 * a click outside, Escape or a scroll, and walks with the arrow keys.
 */
export function showRichMenu(
  x: number,
  y: number,
  entries: RichMenuEntry[],
  label = "Menu",
  /** Open upward: `y` is then where the menu's bottom edge goes. */
  above = false,
  /** The button that opened it: it toggles the menu, gets its keyboard focus
   *  back when the menu closes, and says it opens a menu. */
  anchor?: HTMLElement
) {
  if (anchor && justClosedBy?.anchor === anchor && Date.now() < justClosedBy.until) {
    justClosedBy = null;
    return () => {};
  }
  closeRichMenu();
  const opener = anchor ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const menu = document.createElement("div");
  menu.className = "rich-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", label);
  const items: HTMLButtonElement[] = [];

  for (const entry of entries) {
    if ("divider" in entry) {
      menu.appendChild(Object.assign(document.createElement("div"), { className: "rich-menu-divider" }));
      continue;
    }
    if ("heading" in entry) {
      const heading = document.createElement("div");
      heading.className = "rich-menu-heading";
      heading.textContent = entry.heading;
      menu.appendChild(heading);
      continue;
    }
    if ("node" in entry) {
      menu.appendChild(entry.node);
      items.push(...entry.node.querySelectorAll("button"));
      continue;
    }
    const item = document.createElement("button");
    item.type = "button";
    item.className = `rich-menu-item${entry.danger ? " danger" : ""}`;
    const state = entry.toggle ?? entry.checked;
    item.setAttribute(
      "role",
      entry.toggle !== undefined ? "menuitemcheckbox" : entry.checked === undefined ? "menuitem" : "menuitemradio"
    );
    if (state !== undefined) item.setAttribute("aria-checked", String(state));
    item.disabled = !!entry.disabled;
    const lead = document.createElement("span");
    lead.className = "rich-menu-icon";
    if (entry.badge) {
      lead.classList.add("rich-menu-badge");
      lead.textContent = entry.badge.slice(0, 1).toUpperCase();
    } else if (entry.swatch) {
      const dot = document.createElement("span");
      dot.className = "rich-menu-swatch";
      dot.style.background = entry.swatch;
      lead.appendChild(dot);
    } else if (entry.mark) {
      lead.classList.add("rich-menu-mark");
      lead.innerHTML = entry.mark;
    } else if (entry.icon) lead.appendChild(icon(entry.icon, 15));
    const text = document.createElement("span");
    text.className = "rich-menu-label";
    text.textContent = entry.label;
    if (entry.detail) {
      const lines = document.createElement("span");
      lines.className = "rich-menu-text";
      const detail = document.createElement("span");
      detail.className = "rich-menu-detail";
      detail.textContent = entry.detail;
      lines.append(text, detail);
      item.classList.add("two-line");
      item.append(lead, lines);
    } else {
      item.append(lead, text);
    }
    if (entry.kbd) {
      const kbd = document.createElement("kbd");
      kbd.className = "rich-menu-kbd";
      kbd.textContent = entry.kbd;
      item.appendChild(kbd);
    } else if (entry.toggle !== undefined) {
      item.appendChild(Object.assign(document.createElement("span"), { className: "rich-menu-switch" }));
    } else if (entry.action) {
      item.appendChild(Object.assign(document.createElement("span"), { className: "rich-menu-action", textContent: entry.action }));
    } else if (entry.checked) {
      const tick = document.createElement("span");
      tick.className = "rich-menu-check";
      tick.appendChild(icon("check", 14));
      item.appendChild(tick);
    }
    item.addEventListener("click", (event) => {
      event.stopPropagation();
      if (entry.toggle !== undefined) {
        item.setAttribute("aria-checked", String(item.getAttribute("aria-checked") !== "true"));
      } else {
        close(false);
      }
      entry.run();
    });
    menu.appendChild(item);
    items.push(item);
  }

  const onPointer = (event: MouseEvent) => {
    if (menu.contains(event.target as Node)) return;
    if (anchor?.contains(event.target as Node)) {
      justClosedBy = { anchor, until: Date.now() + 500 };
    }
    close(false);
  };
  const onKey = (event: KeyboardEvent) => {
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const enabled = items.filter((item) => !item.disabled);
      const from = enabled.indexOf(items[at]);
      const step = event.key === "ArrowDown" ? 1 : -1;
      enabled[(from + step + enabled.length) % enabled.length]?.focus();
    }
  };
  const onScroll = (event: Event) => {
    if (!menu.contains(event.target as Node)) close(false);
  };
  const onBlur = () => close(false);
  /** `returnFocus`: Escape (and the scroll/blur paths) hand the keyboard back
   *  to the button that opened the menu, so a keyboard user is not dropped on
   *  the page; a pick or a click elsewhere leaves focus where it goes. */
  function close(returnFocus = true) {
    if (!menu.isConnected) return;
    menu.remove();
    anchor?.setAttribute("aria-expanded", "false");
    if (returnFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    document.removeEventListener("mousedown", onPointer, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("blur", onBlur);
    if (open?.node === menu) open = null;
  }

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  const top = above ? y - rect.height : y;
  menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - rect.height - 8))}px`;
  // Listeners go on after this click has finished, so it cannot close the menu.
  setTimeout(() => {
    document.addEventListener("mousedown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
  });
  anchor?.setAttribute("aria-haspopup", "menu");
  anchor?.setAttribute("aria-expanded", "true");
  open = { node: menu, close };
  return close;
}

/** Open a menu under (or beside) the element that asked for it. */
export function showRichMenuAt(anchor: HTMLElement, entries: RichMenuEntry[], label?: string) {
  const rect = anchor.getBoundingClientRect();
  return showRichMenu(rect.left, rect.bottom + 4, entries, label, false, anchor);
}
