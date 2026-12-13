import { api } from "../ipc";
import { icon } from "./icons";
import { showToast } from "./toast";

export interface MenuAction {
  label: string;
  run: () => void;
}

let menuEl: HTMLElement | null = null;
let lightboxEl: HTMLElement | null = null;

function onMenuPointerDown(event: MouseEvent) {
  if (menuEl && !menuEl.contains(event.target as Node)) closeMenu();
}

function onMenuKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape") closeMenu();
}

export function closeMenu() {
  if (!menuEl) return;
  menuEl.remove();
  menuEl = null;
  document.removeEventListener("mousedown", onMenuPointerDown, true);
  document.removeEventListener("keydown", onMenuKeyDown, true);
}

/** ChatGPT-style context menu anchored at the pointer. */
export function showImageMenu(x: number, y: number, actions: MenuAction[]) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "image-menu";
  menu.setAttribute("role", "menu");
  for (const action of actions) {
    if (action.label === "__divider__") {
      const divider = document.createElement("div");
      divider.className = "image-menu-divider";
      menu.appendChild(divider);
      continue;
    }
    const item = document.createElement("button");
    item.className = "image-menu-item";
    item.setAttribute("role", "menuitem");
    item.textContent = action.label;
    item.addEventListener("click", () => {
      closeMenu();
      action.run();
    });
    menu.appendChild(item);
  }
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menuEl = menu;
  document.addEventListener("mousedown", onMenuPointerDown, true);
  document.addEventListener("keydown", onMenuKeyDown, true);
}

export function closeLightbox() {
  if (!lightboxEl) return;
  lightboxEl.remove();
  lightboxEl = null;
  document.removeEventListener("keydown", onLightboxKeyDown);
}

function onLightboxKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape") closeLightbox();
}

/** Fullscreen view for a thumbnail. */
export function openLightbox(src: string, alt: string) {
  closeLightbox();
  const overlay = document.createElement("div");
  overlay.className = "image-lightbox";
  const image = document.createElement("img");
  image.src = src;
  image.alt = alt;
  const close = document.createElement("button");
  close.className = "image-lightbox-close";
  close.title = "Close";
  close.appendChild(icon("x", 18));
  close.addEventListener("click", () => closeLightbox());
  overlay.appendChild(image);
  overlay.appendChild(close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeLightbox();
  });
  document.body.appendChild(overlay);
  lightboxEl = overlay;
  document.addEventListener("keydown", onLightboxKeyDown);
}

async function copyImage(path: string) {
  try {
    await api.copyImage(path);
    showToast("Image copied to clipboard");
  } catch (error) {
    showToast(`Could not copy image: ${String(error)}`, true);
  }
}

async function saveImageAs(path: string, suggestedName: string) {
  try {
    const saved = await api.saveImageAs(path, suggestedName);
    if (saved) showToast(`Saved to ${saved}`);
  } catch (error) {
    showToast(`Could not save image: ${String(error)}`, true);
  }
}

export function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || "screenshot.png";
}

/** Wire the ChatGPT-style actions onto a rendered screenshot thumbnail. `path`
 *  may be a getter, for a picture whose file changes (an edited one). */
export function attachImageActions(image: HTMLImageElement, path: string | (() => string)) {
  const file = () => (typeof path === "string" ? path : path());
  image.title = "Click to enlarge - right-click for Copy Image or Save Image As...";
  image.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    showImageMenu(event.clientX, event.clientY, [
      { label: "Copy Image", run: () => void copyImage(file()) },
      { label: "Save Image As...", run: () => void saveImageAs(file(), fileNameFromPath(file())) },
      { label: "__divider__", run: () => {} },
      { label: "Open Image", run: () => openLightbox(image.src, image.alt) }
    ]);
  });
  image.addEventListener("click", () => openLightbox(image.src, image.alt));
}
