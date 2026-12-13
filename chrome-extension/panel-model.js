// The side panel's plain parts, kept apart from the page so they can be tested.

/** How many tasks "Recent tasks" keeps. */
export const RECENT_MAX = 20;

/** Task `thread` at the top of the recent list, once. */
export function rememberTask(recent, thread) {
  const entry = {
    id: thread.id,
    scope: thread.scope || "global",
    title: String(thread.title || "New task").slice(0, 120),
    updatedMs: Number(thread.updatedMs) || Date.now(),
  };
  return [entry, ...(recent || []).filter((item) => item.id !== thread.id)].slice(0, RECENT_MAX);
}

export function forgetTask(recent, id) {
  return (recent || []).filter((item) => item.id !== id);
}

/** "just now", "5m", "3h", "2d": how long ago, as the recent list shows it. */
export function ago(ms, now = Date.now()) {
  const minutes = Math.floor((now - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** The tab a message may name: a web page only, never Chrome's own pages or the Web Store. */
export function pageFor(tab) {
  const url = typeof tab?.url === "string" ? tab.url : "";
  if (!/^https?:\/\//i.test(url) || /^https:\/\/chrome(webstore)?\.google\.com\/(webstore|detail|u\/)/i.test(url)) return null;
  return { url, title: String(tab.title || "").trim() || new URL(url).hostname };
}

/** The line the app adds under a message sent with the page attached (chrome-panel.ts). */
const PAGE_LINE = /\n\n\(Sent from my Chrome while on (?:"([^\n]*)" )?(\S+) - open it with target chrome to work on it\.\)$/;

/** A message's own words, and the page it was sent from. */
export function splitPage(text) {
  const match = String(text || "").match(PAGE_LINE);
  if (!match) return { text: String(text || ""), page: null };
  return { text: text.slice(0, match.index), page: { title: match[1] || "", url: match[2] } };
}

/**
 * One reply's work as the panel lists it: tool and group rows with the app's
 * own labels, thought rows, helpers and notes, in the order they happened.
 */
export function stepOf(segment, now = Date.now()) {
  switch (segment?.kind) {
    case "tool":
      return { kind: "step", label: segment.label || segment.name || "Working", status: segment.status || "ok" };
    case "group":
      return {
        kind: "step",
        label: segment.label || "Working",
        status: segment.status || "ok",
        count: Array.isArray(segment.items) ? segment.items.length : 0,
      };
    case "thinking": {
      if (typeof segment.endedMs !== "number") return { kind: "step", label: "Thinking", status: "running" };
      const seconds = Math.max(1, Math.round((segment.endedMs - (segment.startedMs ?? segment.endedMs)) / 1000));
      return { kind: "step", label: `Thought for ${seconds}s`, status: "ok" };
    }
    case "subagent":
      return {
        kind: "step",
        label: `Helper: ${segment.description || segment.name || "a side task"}`,
        status: segment.status === "running" ? "running" : segment.status === "error" ? "error" : "ok",
      };
    case "image":
      return { kind: "step", label: `Picture: ${segment.name || "image"}`, status: "ok" };
    case "note":
      return { kind: "note", text: segment.text || "" };
    case "text":
      return { kind: "text", text: segment.text || "" };
    default:
      return null;
  }
}
