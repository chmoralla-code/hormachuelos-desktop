// Pure helper functions for the Hormachuelos website Community Hub widget.
// Kept DOM-free so every formatting and anti-spam precheck rule can be verified directly.

export const OFFICIAL_DISCORD_CODE = "zM2YhnqbMq";

export const EMOJI_MAP = {
  thumbsup: "👍",
  heart: "❤️",
  fire: "🔥",
  tada: "🎉",
  eyes: "👀",
};

export const EMOJI_ORDER = ["thumbsup", "heart", "fire", "tada", "eyes"];

export const AVATAR_PALETTE = [
  "#ea580c",
  "#d97706",
  "#15803d",
  "#0284c7",
  "#7c3aed",
  "#be185d",
  "#0f766e",
  "#4f46e5",
];

export const ROLE_META = {
  admin: { label: "ADMIN", cls: "is-admin" },
  system: { label: "OFFICIAL", cls: "is-system" },
  max: { label: "MAX", cls: "is-max" },
  pro: { label: "PRO", cls: "is-pro" },
  roblox: { label: "ROBLOX", cls: "is-pro" },
  plus: { label: "PLUS", cls: "is-plus" },
  lite: { label: "LITE", cls: "is-lite" },
};

/** Normalize message text the same way the server validator does before checking limits. */
export function normalizeMessageText(raw) {
  let clean = String(raw ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\x01-\x09\x0B-\x1F\x7F]/g, "")
    .replace(/\n{3,}/g, "\n\n");
  clean = clean.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
  return clean;
}

/**
 * Client-side precheck mirroring the server anti-spam rules so visitors get instant
 * guidance before a request is even sent.
 */
export function precheckMessage(raw, { isAdmin = false, maxLen } = {}) {
  const effectiveMax = Number.isFinite(maxLen) ? maxLen : isAdmin ? 2000 : 600;
  const clean = normalizeMessageText(raw);
  const length = clean.length;

  if (!clean) {
    return { ok: false, code: "empty", detail: "Write a message first.", clean, length, maxLen: effectiveMax };
  }
  if (length > effectiveMax) {
    return {
      ok: false,
      code: "too_long",
      detail: `Messages are limited to ${effectiveMax} characters.`,
      clean,
      length,
      maxLen: effectiveMax,
    };
  }

  if (!isAdmin) {
    const newlines = (clean.match(/\n/g) || []).length;
    if (newlines > 8) {
      return {
        ok: false,
        code: "flood",
        detail: "Please keep messages to 8 lines or fewer.",
        clean,
        length,
        maxLen: effectiveMax,
      };
    }

    if (/(.)\1{14,}/.test(clean)) {
      return {
        ok: false,
        code: "flood",
        detail: "Please avoid spamming repeated characters.",
        clean,
        length,
        maxLen: effectiveMax,
      };
    }

    const letters = clean.replace(/[^A-Za-z]+/g, "");
    const upper = clean.replace(/[^A-Z]+/g, "");
    if (letters.length >= 25 && upper.length / letters.length > 0.85) {
      return {
        ok: false,
        code: "caps",
        detail: "Please turn off all caps before posting.",
        clean,
        length,
        maxLen: effectiveMax,
      };
    }

    const links = clean.match(/https?:\/\/\S+/gi) || [];
    if (links.length > 2) {
      return {
        ok: false,
        code: "links",
        detail: "Please keep messages to 2 links or fewer.",
        clean,
        length,
        maxLen: effectiveMax,
      };
    }

    const inviteRe = /(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/([A-Za-z0-9-]+)/gi;
    let inviteMatch;
    while ((inviteMatch = inviteRe.exec(clean)) !== null) {
      if (inviteMatch[1] !== OFFICIAL_DISCORD_CODE) {
        return {
          ok: false,
          code: "links",
          detail: "External Discord invite links are not allowed.",
          clean,
          length,
          maxLen: effectiveMax,
        };
      }
    }
  }

  return { ok: true, code: "", detail: "", clean, length, maxLen: effectiveMax };
}

function pushLinksFromSegment(segment, tokens) {
  if (!segment) return;
  const urlRe = /https?:\/\/[^\s<>()]+/gi;
  let lastIndex = 0;
  let match;
  while ((match = urlRe.exec(segment)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", value: segment.slice(lastIndex, match.index) });
    }
    let rawUrl = match[0];
    let trailing = "";
    while (rawUrl.length > 0 && /[.,!?;:'")\]]$/.test(rawUrl)) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }
    let safeHref = "";
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        safeHref = parsed.href;
      }
    } catch {
      safeHref = "";
    }
    if (safeHref) {
      tokens.push({ type: "link", value: rawUrl, href: safeHref });
    } else {
      tokens.push({ type: "text", value: rawUrl });
    }
    if (trailing) {
      tokens.push({ type: "text", value: trailing });
    }
    lastIndex = urlRe.lastIndex;
  }
  if (lastIndex < segment.length) {
    tokens.push({ type: "text", value: segment.slice(lastIndex) });
  }
}

/**
 * Splits plain message text into safe render tokens (`text`, `link`, `code`, `break`)
 * with strict http/https URL validation and zero HTML interpolation.
 */
export function tokenizeMessage(text) {
  const tokens = [];
  const lines = String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) tokens.push({ type: "break" });
    const line = lines[i];
    if (!line) continue;

    const codeRe = /`([^`\n]+)`/g;
    let last = 0;
    let codeMatch;
    while ((codeMatch = codeRe.exec(line)) !== null) {
      if (codeMatch.index > last) {
        pushLinksFromSegment(line.slice(last, codeMatch.index), tokens);
      }
      tokens.push({ type: "code", value: codeMatch[1] });
      last = codeRe.lastIndex;
    }
    if (last < line.length) {
      pushLinksFromSegment(line.slice(last), tokens);
    }
  }
  return tokens;
}

/** Format remaining seconds cleanly for slowmode and timeout countdowns. */
export function formatCountdown(seconds) {
  const total = Math.max(0, Math.ceil(Number(seconds) || 0));
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, "0")}m`;
  }
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

/** Short relative timestamp for channel messages and headers. */
export function formatRelativeTime(iso, nowMs = Date.now()) {
  const ts = typeof iso === "number" ? iso : Date.parse(String(iso ?? ""));
  if (!Number.isFinite(ts)) return "";
  const diff = Math.max(0, nowMs - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Human-friendly exact timestamp for message headers and tooltips. */
export function formatExactTime(iso, nowMs = Date.now()) {
  const ts = typeof iso === "number" ? iso : Date.parse(String(iso ?? ""));
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const now = new Date(nowMs);
  const timeStr = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `Today at ${timeStr}`;
  const yesterday = new Date(nowMs - 86_400_000);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `Yesterday at ${timeStr}`;
  const dateStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${dateStr}, ${timeStr}`;
}

/** Whether two consecutive messages belong visually in the same author block. */
export function shouldGroupMessage(prev, curr) {
  if (!prev || !curr) return false;
  if (prev.channel_slug !== curr.channel_slug) return false;
  if (curr.reply_to_id || curr.reply_preview) return false;
  if (prev.deleted_at || curr.deleted_at) return false;

  const sameAuthor =
    prev.user_id && curr.user_id
      ? prev.user_id === curr.user_id
      : !prev.user_id &&
        !curr.user_id &&
        prev.author_name === curr.author_name &&
        prev.author_role === curr.author_role;
  if (!sameAuthor) return false;

  const t1 = Date.parse(prev.created_at);
  const t2 = Date.parse(curr.created_at);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return false;
  return Math.abs(t2 - t1) <= 5 * 60 * 1000;
}

/** Group reaction rows into per-message summaries sorted in standard emoji order. */
export function aggregateReactions(rows, currentUserId = "") {
  const byMessage = new Map();
  for (const row of rows || []) {
    if (!row || !EMOJI_MAP[row.emoji]) continue;
    const msgId = Number(row.message_id);
    if (!Number.isFinite(msgId)) continue;
    let msgMap = byMessage.get(msgId);
    if (!msgMap) {
      msgMap = new Map();
      byMessage.set(msgId, msgMap);
    }
    let entry = msgMap.get(row.emoji);
    if (!entry) {
      entry = { emoji: row.emoji, glyph: EMOJI_MAP[row.emoji], count: 0, mine: false };
      msgMap.set(row.emoji, entry);
    }
    entry.count += 1;
    if (currentUserId && row.user_id === currentUserId) {
      entry.mine = true;
    }
  }

  const out = new Map();
  for (const [msgId, msgMap] of byMessage.entries()) {
    const list = [];
    for (const emoji of EMOJI_ORDER) {
      const item = msgMap.get(emoji);
      if (item && item.count > 0) list.push(item);
    }
    out.set(msgId, list);
  }
  return out;
}
