/**
 * The side panel of the HORMACHUELOS extension in the user's Chrome: a chat
 * typed there runs here, on this PC, and the panel shows it as the phone
 * does - the same lean copy of the transcript (remote.ts), sent through the
 * extension's native host instead of the cloud. Only the chat the panel has
 * open is sent, and a burst of steps sends one copy.
 */
import { listen } from "@tauri-apps/api/event";
import { api } from "./ipc";
import { leanThread, type RemoteStoredThread } from "./remote";

/** What one copy is built from, taken when the gap closes. */
export interface PanelSnapshot {
  scope: string | null;
  running: boolean;
  stored: RemoteStoredThread;
}

/** The gap between copies while a reply streams: live enough to read along. */
const GAP_MS = 400;

let shown: string | null = null;
let timer: number | undefined;
let pending: { id: string; take: () => PanelSnapshot } | null = null;

/** The chat the panel shows now; null for a new, empty task. */
export function chromePanelShow(id: string | null): void {
  shown = id;
}

export function chromePanelShows(id: string): boolean {
  return shown === id;
}

export function chromePanelSend(message: Record<string, unknown>): void {
  void api.chromePanel(message).catch(() => {});
}

/** Queue a copy of chat `id` for the panel, when the panel shows it. */
export function chromePanelPublish(id: string, take: () => PanelSnapshot, immediate = false): void {
  if (id !== shown) return;
  pending = { id, take };
  if (timer !== undefined) {
    if (!immediate) return;
    window.clearTimeout(timer);
    timer = undefined;
  }
  if (immediate) flush();
  else timer = window.setTimeout(flush, GAP_MS);
}

function flush(): void {
  timer = undefined;
  const next = pending;
  pending = null;
  // The panel may have moved to another chat while this one waited.
  if (next && next.id === shown) chromePanelSendThread(next.take());
}

/** One copy of a chat, sent now. */
export function chromePanelSendThread({ scope, running, stored }: PanelSnapshot): void {
  chromePanelSend({ kind: "thread", id: stored.id, scope: scope ?? "global", running, ...leanThread(stored) });
}

/** Messages the panel sends: prompts, Stop, approvals, which chat to show. */
export function onChromePanel(handler: (message: any) => void): void {
  void listen("chrome-panel", (event) => handler(event.payload));
}

/**
 * The page the user had open in Chrome, as a line under their message. The
 * AI works only in its own tab group, so the line tells it where to go; the
 * user sees the same line in the chat, so nothing travels unseen.
 */
export function chromePageLine(page: unknown): string {
  const url = typeof (page as any)?.url === "string" ? (page as any).url.trim() : "";
  if (!/^https?:\/\//i.test(url)) return "";
  const raw = typeof (page as any)?.title === "string" ? (page as any).title : "";
  const title = raw.replace(/\s+/g, " ").trim().slice(0, 120);
  return `(Sent from my Chrome while on ${title ? `"${title}" ` : ""}${url.slice(0, 500)} - open it with target chrome to work on it.)`;
}
