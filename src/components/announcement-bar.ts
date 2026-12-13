import "./announcement-bar.css";
import type { AppAnnouncement } from "../cloud";

const DISMISSED_KEY = "horma-app-announcement-dismissed-v1";
const POPUP_SEEN_KEY = "horma-app-announcement-popup-seen-v1";
const POPUP_COLD_WINDOW_MS = 24 * 60 * 60 * 1000;

function readStoredRevision(key: string): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  } catch {
    return 0;
  }
}

function saveStoredRevision(key: string, revision: number): void {
  try {
    window.localStorage.setItem(key, String(revision));
  } catch {
    /* ignore blocked storage */
  }
}

function clearStoredKey(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore blocked storage */
  }
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

export interface AnnouncementBarHooks {
  openExternal: (url: string) => void;
  onPopup?: () => void | Promise<void>;
}

/**
 * Slim announcement bar shown directly below the top bar across Code and Chat
 * modes. When "Popup now" fires, the slim bar slides back in and wakes the app.
 */
export class AnnouncementBar {
  readonly node: HTMLElement;
  private readonly hooks: AnnouncementBarHooks;
  private readonly badgeEl: HTMLSpanElement;
  private readonly msgEl: HTMLSpanElement;
  private readonly linkBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private current: AppAnnouncement | null = null;

  constructor(hooks: AnnouncementBarHooks) {
    this.hooks = hooks;
    this.node = document.createElement("div");
    this.node.className = "app-announce-bar";
    this.node.setAttribute("role", "region");
    this.node.setAttribute("aria-label", "Announcement");
    this.node.hidden = true;

    const inner = document.createElement("div");
    inner.className = "app-announce-inner";

    this.badgeEl = document.createElement("span");
    this.badgeEl.className = "app-announce-badge";
    this.badgeEl.hidden = true;

    this.msgEl = document.createElement("span");
    this.msgEl.className = "app-announce-msg";

    this.linkBtn = document.createElement("button");
    this.linkBtn.type = "button";
    this.linkBtn.className = "app-announce-link";
    this.linkBtn.hidden = true;
    this.linkBtn.addEventListener("click", () => {
      const url = this.current?.linkUrl.trim() ?? "";
      if (isHttpUrl(url)) this.hooks.openExternal(url);
    });

    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "app-announce-close";
    this.closeBtn.setAttribute("aria-label", "Dismiss announcement");
    this.closeBtn.title = "Dismiss announcement";
    this.closeBtn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
    this.closeBtn.addEventListener("click", () => {
      if (this.current) saveStoredRevision(DISMISSED_KEY, this.current.revision);
      this.node.classList.remove("is-pop");
      this.node.hidden = true;
    });

    inner.append(this.badgeEl, this.msgEl, this.linkBtn);
    this.node.append(inner, this.closeBtn);
  }

  /** Apply an announcement update from startup fetch, live watcher, or periodic sync. */
  update(item: AppAnnouncement | null, options?: { live?: boolean }): void {
    this.current = item;

    let popped = false;
    if (item && item.active && item.message.trim() && item.popupRevision > 0 && item.popupAt) {
      const seen = readStoredRevision(POPUP_SEEN_KEY);
      if (item.popupRevision > seen) {
        const ageMs = Date.now() - Date.parse(item.popupAt);
        const shouldWake =
          Boolean(options?.live) ||
          (Number.isFinite(ageMs) && ageMs >= -60_000 && ageMs <= POPUP_COLD_WINDOW_MS);
        saveStoredRevision(POPUP_SEEN_KEY, item.popupRevision);
        if (shouldWake) {
          clearStoredKey(DISMISSED_KEY);
          popped = true;
          void this.hooks.onPopup?.();
        }
      }
    }

    if (!item || !item.active || !item.message.trim() || item.revision <= readStoredRevision(DISMISSED_KEY)) {
      this.node.classList.remove("is-pop");
      this.node.hidden = true;
      return;
    }

    const badge = item.badge.trim();
    this.badgeEl.textContent = badge;
    this.badgeEl.hidden = !badge;

    this.msgEl.textContent = item.message.trim();

    const url = item.linkUrl.trim();
    if (isHttpUrl(url)) {
      this.linkBtn.textContent = item.linkLabel.trim() || "Learn more";
      this.linkBtn.hidden = false;
    } else {
      this.linkBtn.textContent = "";
      this.linkBtn.hidden = true;
    }

    this.node.hidden = false;
    if (popped) {
      this.node.classList.remove("is-pop");
      void this.node.offsetWidth;
      this.node.classList.add("is-pop");
    }
  }
}
