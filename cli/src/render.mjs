// Terminal rendering: truecolor styles, alignment, the markdown-to-lines pass
// that keeps the app's reply layout (## headings, **bold** lead-ins, `---`
// dividers, tables), and the blocky HORMACHUELOS logo.

export const THEME = {
  text: "#e5e7eb",
  bright: "#ffffff",
  dim: "#7b8494",
  faint: "#454c59",
  blue: "#3b82f6",
  blueDeep: "#1d4ed8",
  panel: "#1c1d21",
  violet: "#a78bfa",
  orange: "#f59e0b",
  amber: "#eab308",
  green: "#22c55e",
  red: "#f87171",
  code: "#a5d6ff"
};

const RESET = "\x1b[0m";

function rgb(hex) {
  const value = String(hex).replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16) || 0);
}

export function fg(hex, text) {
  const [r, g, b] = rgb(hex);
  return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
}

export function bg(hex, text) {
  const [r, g, b] = rgb(hex);
  return `\x1b[48;2;${r};${g};${b}m${text}\x1b[49m`;
}

export function bold(text) {
  return `\x1b[1m${text}\x1b[22m`;
}

export function dim(text) {
  return `\x1b[2m${text}\x1b[22m`;
}

export function italic(text) {
  return `\x1b[3m${text}\x1b[23m`;
}

export function stripAnsi(text) {
  return String(text).replace(/\x1b\[[0-9;]*m/g, "");
}

/**
 * Outside text - replies, tool lines, engine and server words - with its
 * control codes removed: one could rewrite the clipboard (ESC ]52), clear the
 * screen or draw a fake one. Tab and newline stay. Run it before styling,
 * never after: the CLI's own colours are control codes too.
 */
export function safeText(text) {
  return String(text ?? "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

function charWidth(cp) {
  if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function width(text) {
  let total = 0;
  for (const ch of stripAnsi(text)) total += charWidth(ch.codePointAt(0));
  return total;
}

/** Cut to a visible width, keeping the escape sequences that lead up to it. */
export function clip(text, max) {
  if (max <= 0) return "";
  const source = String(text);
  let out = "";
  let visible = 0;
  let at = 0;
  while (at < source.length && visible < max) {
    if (source[at] === "\x1b") {
      const end = source.indexOf("m", at);
      if (end === -1) break;
      out += source.slice(at, end + 1);
      at = end + 1;
      continue;
    }
    const cp = source.codePointAt(at);
    const ch = String.fromCodePoint(cp);
    const w = charWidth(cp);
    if (visible + w > max) break;
    out += ch;
    visible += w;
    at += ch.length;
  }
  return out === source ? out : `${out}${RESET}`;
}

export function pad(text, target) {
  const missing = target - width(text);
  return missing > 0 ? text + " ".repeat(missing) : text;
}

export function formatTokens(count) {
  const value = Number(count) || 0;
  if (value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(value));
}

export function formatWhen(ms, { withTime = false } = {}) {
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const day = date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  if (!withTime) return day;
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day}, ${time}`;
}

export function letterSpaced(name) {
  return [...name].join(" ");
}

// ── styled segments and wrapping ──────────────────────────────────────────

function seg(text, style = null) {
  return { text, style };
}

function wrapSegments(segments, maxWidth) {
  const lines = [[]];
  let col = 0;
  const current = () => lines[lines.length - 1];
  const push = (text, style) => {
    current().push(seg(text, style));
    col += width(text);
  };
  const newline = () => {
    lines.push([]);
    col = 0;
  };

  for (const piece of segments) {
    for (const part of String(piece.text).split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        if (col === 0) continue;
        if (col + 1 > maxWidth) {
          newline();
          continue;
        }
        push(" ", piece.style);
        continue;
      }
      const partWidth = width(part);
      if (col + partWidth > maxWidth && col > 0) newline();
      if (partWidth > maxWidth) {
        let rest = part;
        while (width(rest) > maxWidth - col) {
          const room = maxWidth - col;
          let take = "";
          let visible = 0;
          for (const ch of rest) {
            const w = charWidth(ch.codePointAt(0));
            if (visible + w > room) break;
            take += ch;
            visible += w;
          }
          if (!take) break;
          push(take, piece.style);
          rest = rest.slice(take.length);
          newline();
        }
        if (rest) push(rest, piece.style);
        continue;
      }
      push(part, piece.style);
    }
  }
  return lines;
}

function joinLine(segments) {
  return segments.map((piece) => (piece.style ? piece.style(piece.text) : piece.text)).join("");
}

/** Plain text (no markdown) wrapped to a width - for user lines and notes. */
export function wrapPlain(text, maxWidth) {
  return wrapSegments([seg(safeText(text))], Math.max(8, maxWidth)).map(joinLine);
}

function hang(prefix, content, maxWidth) {
  const prefixWidth = width(joinLine(prefix));
  const room = Math.max(8, maxWidth - prefixWidth);
  const wrapped = wrapSegments(content, room);
  return wrapped.map((line, index) =>
    index === 0
      ? joinLine(prefix) + joinLine(line)
      : " ".repeat(prefixWidth) + joinLine(line)
  );
}

// ── inline markdown ───────────────────────────────────────────────────────

// Underscore emphasis only at word edges, so snake_case_name keeps its underscores.
const INLINE = /(\*\*[^*]+\*\*|(?<!\w)__[^_]+__(?!\w)|`[^`]+`|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w)|\[[^\]]+\]\([^)]+\))/g;

const STYLE = {
  bold: (text) => bold(text),
  code: (text) => bg(THEME.panel, fg(THEME.bright, text)),
  italic: (text) => italic(text),
  dim: (text) => dim(text)
};

function parseInline(text) {
  const out = [];
  let cursor = 0;
  for (const match of String(text).matchAll(INLINE)) {
    if (match.index > cursor) out.push(seg(text.slice(cursor, match.index)));
    const token = match[0];
    if (token.startsWith("**") || token.startsWith("__")) {
      for (const piece of parseInline(token.slice(2, -2))) {
        out.push({ text: piece.text, style: (text) => STYLE.bold(piece.style ? piece.style(text) : text) });
      }
    } else if (token.startsWith("`")) {
      out.push(seg(token.slice(1, -1), STYLE.code));
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      out.push(seg(link[1]));
      const url = link[2];
      if (url && !url.startsWith(link[1])) {
        out.push(seg(width(url) > 44 ? ` (${url.slice(0, 43)}…)` : ` (${url})`, STYLE.dim));
      }
    } else {
      for (const piece of parseInline(token.slice(1, -1))) {
        out.push({ text: piece.text, style: (text) => STYLE.italic(piece.style ? piece.style(text) : text) });
      }
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) out.push(seg(text.slice(cursor)));
  return out;
}

/** A table cell without its markdown: only paired markers go, so my_file and 2*3 stay. */
function plainText(text) {
  return stripAnsi(String(text))
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(?<![\w*])(\*\*?)(?=\S)(.+?)(?<=\S)\1(?![\w*])/g, "$2")
    .replace(/(?<![\w_])(__?)(?=\S)(.+?)(?<=\S)\1(?![\w_])/g, "$2");
}

function tableCells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => plainText(cell.trim()));
}

function renderTable(rows, maxWidth) {
  const columns = Math.max(...rows.map((row) => row.length));
  const widths = Array.from({ length: columns }, (_, index) =>
    Math.max(...rows.map((row) => width(row[index] ?? "")))
  );
  const gaps = 2 * (columns - 1);
  let total = widths.reduce((sum, w) => sum + w, 0) + gaps;
  while (total > maxWidth) {
    let widest = 0;
    widths.forEach((w, index) => {
      if (w > widths[widest]) widest = index;
    });
    if (widths[widest] <= 6) break;
    widths[widest] -= 1;
    total -= 1;
  }
  const renderRow = (row, style) =>
    row
      .map((cell, index) => {
        const text = pad(clip(cell ?? "", widths[index]), widths[index]);
        return style ? style(text) : text;
      })
      .join("  ");

  return rows.map((row, index) => {
    if (index === 1) {
      return fg(THEME.faint, widths.map((w) => "─".repeat(w)).join("  "));
    }
    if (index === 0) return renderRow(row, (text) => bold(fg(THEME.bright, text)));
    return renderRow(row, null);
  });
}

/**
 * Markdown in, styled terminal lines out. The layout rules are the app's:
 * ## headings, **bold** lead-ins, `---` dividers, small tables, fenced code.
 */
export function renderMarkdown(markdown, maxWidth) {
  const widthLimit = Math.max(24, maxWidth);
  const source = safeText(String(markdown ?? "").replace(/\r\n?/g, "\n")).split("\n");
  const out = [];
  let at = 0;

  const pushBlank = () => {
    if (out.length && out[out.length - 1] !== "") out.push("");
  };

  while (at < source.length) {
    const line = source[at];

    const fence = /^\s*```+\s*(\S*)\s*$/.exec(line);
    if (fence) {
      pushBlank();
      at += 1;
      const code = [];
      while (at < source.length && !/^\s*```+\s*$/.test(source[at])) {
        code.push(source[at]);
        at += 1;
      }
      at += 1;
      for (const codeLine of code) {
        for (const wrapped of wrapSegments([seg(codeLine || " ", STYLE.code)], Math.max(8, widthLimit - 2))) {
          out.push(`${fg(THEME.faint, "▏")} ${joinLine(wrapped)}`);
        }
      }
      pushBlank();
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (at < source.length && /^\s*\|.*\|\s*$/.test(source[at])) {
        rows.push(tableCells(source[at]));
        at += 1;
      }
      if (rows.length >= 2 && rows[1].every((cell) => /^:?-{2,}:?$/.test(cell))) {
        pushBlank();
        out.push(...renderTable(rows, widthLimit));
        pushBlank();
        continue;
      }
      for (const row of rows) out.push(...wrapSegments(parseInline(`| ${row.join(" | ")} |`), widthLimit).map(joinLine));
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      pushBlank();
      out.push(...wrapSegments([seg(heading[2].replace(/\s+#+\s*$/, ""), STYLE.bold)], widthLimit).map((wrapped) =>
        joinLine(wrapped.map((piece) => seg(piece.text, (text) => fg(THEME.bright, STYLE.bold(text)))))
      ));
      pushBlank();
      at += 1;
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      pushBlank();
      out.push(fg(THEME.faint, "─".repeat(Math.max(3, Math.min(widthLimit, 72)))));
      pushBlank();
      at += 1;
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      out.push(...hang([seg("• ", STYLE.dim)], parseInline(bullet[1]), widthLimit));
      at += 1;
      continue;
    }

    const ordered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (ordered) {
      out.push(...hang([seg(`${ordered[1]}. `, STYLE.dim)], parseInline(ordered[2]), widthLimit));
      at += 1;
      continue;
    }

    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      out.push(...hang([seg("▏ ", STYLE.dim)], parseInline(quote[1]), widthLimit).map((row) => dim(row)));
      at += 1;
      continue;
    }

    if (!line.trim()) {
      pushBlank();
      at += 1;
      continue;
    }

    out.push(...wrapSegments(parseInline(line), widthLimit).map(joinLine));
    at += 1;
  }

  while (out.length && out[out.length - 1] === "") out.pop();
  while (out.length && out[0] === "") out.shift();
  return out;
}

// ── the logo ──────────────────────────────────────────────────────────────

const GLYPHS = {
  H: ["█   █", "█   █", "█   █", "█████", "█   █", "█   █"],
  O: ["█████", "█   █", "█   █", "█   █", "█   █", "█████"],
  R: ["████ ", "█   █", "█   █", "████ ", "█  █ ", "█   █"],
  M: ["█   █", "██ ██", "█ █ █", "█   █", "█   █", "█   █"],
  A: [" ███ ", "█   █", "█   █", "█████", "█   █", "█   █"],
  C: [" ████", "█    ", "█    ", "█    ", "█    ", " ████"],
  U: ["█   █", "█   █", "█   █", "█   █", "█   █", "█████"],
  E: ["█████", "█    ", "████ ", "█    ", "█    ", "█████"],
  L: ["█    ", "█    ", "█    ", "█    ", "█    ", "█████"],
  S: [" ████", "█    ", " ███ ", "    █", "    █", "████ "]
};

const SHADES = ["#3f4753", "#5b6472", "#7b8494", "#a9b1bd", "#d5dae2", "#ffffff"];

export function logoWidth() {
  return "HORMACHUELOS".length * 6 - 1;
}

/** The wordmark as block letters, dimmer at the top like the app's logo. */
export function logoLines() {
  const rows = Array.from({ length: 6 }, () => []);
  for (const ch of "HORMACHUELOS") {
    const glyph = GLYPHS[ch];
    if (!glyph) return [];
    for (let row = 0; row < 6; row += 1) rows[row].push(glyph[row]);
  }
  return rows.map((row, index) => fg(SHADES[index], row.join(" ")));
}
