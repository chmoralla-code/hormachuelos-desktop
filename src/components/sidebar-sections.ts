/**
 * The sidebar's light section labels inside a workspace's chat list:
 * Pinned, Today, Yesterday, This week, Older. Pure, so it is tested alone.
 */

export type Section = "Pinned" | "Today" | "Yesterday" | "This week" | "Older";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Which section a chat belongs to, by its pin and last update, as seen at `now`. */
export function sectionFor(chat: { pinned?: boolean; updatedMs: number }, now: number): Section {
  if (chat.pinned) return "Pinned";
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const start = today.getTime();
  if (chat.updatedMs >= start) return "Today";
  if (chat.updatedMs >= start - DAY_MS) return "Yesterday";
  if (chat.updatedMs >= start - 6 * DAY_MS) return "This week";
  return "Older";
}

/**
 * When a chat was last used, in the words its section makes natural: the time
 * of day in Today ("2:45 PM"), "Yesterday", the weekday in This week
 * ("Monday"), and the date further back ("Nov 3", with the year once it differs).
 */
export function timeLabel(updatedMs: number, now: number): string {
  if (!updatedMs) return "";
  const when = new Date(updatedMs);
  if (now - updatedMs < 60_000) return "Just now";
  switch (sectionFor({ updatedMs }, now)) {
    case "Today":
      return when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    case "Yesterday":
      return "Yesterday";
    case "This week":
      return when.toLocaleDateString("en-US", { weekday: "long" });
    default: {
      const sameYear = when.getFullYear() === new Date(now).getFullYear();
      return when.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
    }
  }
}

/** When a chat was last used, in full: "11/27/2026 · 11:51 AM". */
export function stampLabel(updatedMs: number): string {
  if (!updatedMs) return "";
  const when = new Date(updatedMs);
  const date = when.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric" });
  const time = when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${date} · ${time}`;
}

/** A chat's card icon (an icons.ts name) and its color family. */
export interface ChatLook {
  icon: string;
  tone: "orange" | "green" | "blue" | "pink" | "purple" | "teal" | "amber" | "gray";
}

/** Guessed from words in the title; the first rule that matches wins. */
const LOOKS: Array<[RegExp, ChatLook]> = [
  [/\b(bug|fix|error|crash|broken|issue)/i, { icon: "bug", tone: "pink" }],
  [/\b(pay|gcash|maya|checkout|price|order|shop|store|sari)/i, { icon: "zap", tone: "green" }],
  [/\b(roblox|game|obby|play)/i, { icon: "play", tone: "purple" }],
  [/\b(login|signup|auth|security|password|safe)/i, { icon: "shield", tone: "teal" }],
  [/\b(video|film|clip|movie)/i, { icon: "film", tone: "pink" }],
  [/\b(music|song|audio|sound)/i, { icon: "music", tone: "purple" }],
  [/\b(logo|design|image|photo|picture|color|style)/i, { icon: "palette", tone: "amber" }],
  [/\b(app|mobile|phone|android|ios|expo)/i, { icon: "phone", tone: "blue" }],
  [/\b(site|website|page|landing|web|html)/i, { icon: "globe", tone: "blue" }],
  [/\b(flight|travel|trip|hotel|cebu|manila)/i, { icon: "globe", tone: "teal" }],
  [/\b(git|commit|branch|merge|deploy|cli|script|terminal)/i, { icon: "terminal", tone: "gray" }],
  [/\b(school|thesis|essay|research|study|homework)/i, { icon: "file", tone: "orange" }]
];

export function chatLook(title: string): ChatLook {
  for (const [pattern, look] of LOOKS) if (pattern.test(title)) return look;
  return { icon: "chatRound", tone: "orange" };
}

/** The tool-call sticker (stickers.ts) a chat wears in the side panel, from the same title rules. */
const CHAT_STICKERS: Record<string, string> = {
  bug: "bug",
  zap: "zap",
  play: "joystick",
  shield: "shield",
  film: "camera",
  music: "speaker",
  palette: "palette",
  phone: "rocket",
  globe: "globe",
  terminal: "terminal",
  file: "book",
  chatRound: "chat"
};

export function chatSticker(title: string): string {
  return CHAT_STICKERS[chatLook(title).icon] ?? "chat";
}

/**
 * For each chat in display order, the label to put above it, or null. A label
 * shows only where the section changes, each section at most once, and none
 * at all when every chat sits in the same section (a lone "Today" is noise).
 */
export function sectionLabels(chats: Array<{ pinned?: boolean; updatedMs: number }>, now: number): Array<Section | null> {
  const sections = chats.map((chat) => sectionFor(chat, now));
  if (new Set(sections).size < 2) return sections.map(() => null);
  const seen = new Set<Section>();
  return sections.map((section) => {
    if (seen.has(section)) return null;
    seen.add(section);
    return section;
  });
}

/**
 * The Chat side's chats sorted into its groups, in group order, each keeping
 * the list's order. A chat in no group, or in one that is gone, stays loose.
 */
export function byGroup<C extends { group?: string }>(
  chats: C[],
  groups: Array<{ id: string; name: string }>
): { groups: Array<{ id: string; name: string; chats: C[] }>; loose: C[] } {
  const sorted = groups.map((group) => ({ ...group, chats: [] as C[] }));
  const home = new Map(sorted.map((group) => [group.id, group.chats]));
  const loose: C[] = [];
  for (const chat of chats) (home.get(chat.group ?? "") ?? loose).push(chat);
  return { groups: sorted, loose };
}

/** A search snippet as [before, match, after], so the match can stand out; no match is all "before". */
export function splitAtMatch(snippet: string, query: string): [string, string, string] {
  const at = query ? snippet.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return [snippet, "", ""];
  return [snippet.slice(0, at), snippet.slice(at, at + query.length), snippet.slice(at + query.length)];
}

/** How long a run has gone: "0:42", "12:05", "1:02:09". */
export function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
