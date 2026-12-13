/**
 * Pure logic for the Chat side's side-by-side Document Editor:
 * - Deriving titles & reading stats
 * - Mapping a highlighted selection from either rendered Preview text or raw
 *   Markdown back to exact character offsets in the Markdown source
 * - Splicing targeted AI rewrites cleanly into the document
 * - Parsing <doc_edit> / <doc_replace> replies
 * - Undo / Redo version stack
 *
 * Kept free of the DOM so its test suite runs directly under plain `node --test`.
 */

export interface DocState {
  title: string;
  content: string;
  open?: boolean;
}

export interface TextRange {
  start: number;
  end: number;
}

export interface PendingDocEdit {
  mode: "selection" | "whole";
  instruction: string;
  /** Snapshot of the content at the moment the edit was requested. */
  baseContent: string;
  /** Range in `baseContent` when `mode === "selection"`. */
  range?: TextRange;
  /** Exact selected snippet in `baseContent`, used as fallback anchor if user typed while waiting. */
  selectedText?: string;
}

export interface DocQuickAction {
  id: string;
  label: string;
  instruction: string;
}

export const DOC_QUICK_ACTIONS: readonly DocQuickAction[] = [
  { id: "shorter", label: "Shorter", instruction: "Make this shorter and tighter while keeping the main meaning." },
  { id: "formal", label: "Formal", instruction: "Rewrite this in a more formal, professional tone." },
  { id: "simpler", label: "Simpler", instruction: "Rewrite this in simpler, plain everyday words." },
  { id: "tagalog", label: "Tagalog", instruction: "Translate this into natural, clear Filipino (Tagalog)." },
  { id: "polish", label: "Fix grammar", instruction: "Fix grammar, spelling, and flow while keeping the original meaning." }
];

/** Pick a clean document title from the first heading, bold line, or opening line. */
export function deriveDocTitle(content: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(```|~~~|---+$|\*\*\*+$)/.test(line));
  const first = lines.find((line) => /^#{1,6}\s/.test(line) || /^\*\*[^*]+\*\*$/.test(line)) ?? lines[0] ?? "";
  const clean = first
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^(#{1,6}|[-*+>]|\d+[.)])\s+/, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Untitled document";
  if (clean.length <= 64) return clean;
  return `${clean.slice(0, 61).replace(/\s+\S*$/, "")}…`;
}

/** Word count and estimated reading time (~200 words/min). */
export function docStats(content: string): { words: number; minutes: number; label: string } {
  const plain = stripMarkdownWithMap(content).plain.trim();
  const words = plain ? plain.split(/\s+/).filter((w) => /[A-Za-z0-9\u00C0-\u024F]/.test(w)).length : 0;
  if (words === 0) return { words: 0, minutes: 0, label: "Empty document" };
  const minutes = Math.max(1, Math.round(words / 200));
  const wordLabel = words === 1 ? "1 word" : `${words.toLocaleString("en-US")} words`;
  return { words, minutes, label: `${wordLabel} · ~${minutes} min read` };
}

/**
 * Strip common Markdown syntax into plain text while recording, for each plain
 * character, the `[rawStart, rawEnd)` span it came from in `markdown`.
 * Used to locate text the user highlighted in the formatted Preview view back
 * inside the raw Markdown source.
 */
export function stripMarkdownWithMap(markdown: string): { plain: string; starts: number[]; ends: number[] } {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const n = markdown.length;
  let i = 0;
  let atLineStart = true;

  const push = (ch: string, start: number, end: number) => {
    chars.push(ch);
    starts.push(start);
    ends.push(end);
  };

  while (i < n) {
    const ch = markdown[i];

    // Line-start block prefixes: headings (# ), blockquotes (> ), list markers (- , * , 1. )
    if (atLineStart) {
      if (ch === " " || ch === "\t") {
        i++;
        continue;
      }
      const head = markdown.slice(i).match(/^#{1,6}[ \t]+/);
      if (head) {
        i += head[0].length;
        atLineStart = false;
        continue;
      }
      const quote = markdown.slice(i).match(/^>[ \t]?/);
      if (quote) {
        i += quote[0].length;
        continue;
      }
      const bullet = markdown.slice(i).match(/^(?:[-*+][ \t]+|\d+[.)][ \t]+)/);
      if (bullet) {
        i += bullet[0].length;
        atLineStart = false;
        continue;
      }
      const fence = markdown.slice(i).match(/^(?:```|~~~)[^\n]*/);
      if (fence) {
        i += fence[0].length;
        atLineStart = false;
        continue;
      }
    }

    if (ch === "\n") {
      push("\n", i, i + 1);
      i++;
      atLineStart = true;
      continue;
    }
    if (ch === "\r") {
      i++;
      continue;
    }

    atLineStart = false;

    // Markdown links [label](url) -> emit label mapped to its own raw positions.
    if (ch === "[") {
      const closeBracket = markdown.indexOf("]", i + 1);
      if (closeBracket > i + 1 && markdown[closeBracket + 1] === "(") {
        const closeParen = markdown.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 1 && !markdown.slice(i, closeParen).includes("\n")) {
          for (let k = i + 1; k < closeBracket; k++) {
            push(markdown[k], k, k + 1);
          }
          // Extend the last emitted char's end to include ](url) so replacing the link doesn't leave stray URL syntax.
          if (ends.length > 0 && starts[starts.length - 1] >= i + 1) {
            starts[starts.length - (closeBracket - i - 1)] = i;
            ends[ends.length - 1] = closeParen + 1;
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Inline emphasis/code delimiters: **, __, ~~, *, _, `
    if (
      (ch === "*" && markdown[i + 1] === "*") ||
      (ch === "_" && markdown[i + 1] === "_") ||
      (ch === "~" && markdown[i + 1] === "~")
    ) {
      i += 2;
      continue;
    }
    if (ch === "*" || ch === "`") {
      i += 1;
      continue;
    }
    // Single underscore only acts as emphasis when at a word boundary, not inside snake_case.
    if (ch === "_") {
      const prev = i > 0 ? markdown[i - 1] : " ";
      const next = i + 1 < n ? markdown[i + 1] : " ";
      if (!/[A-Za-z0-9]/.test(prev) || !/[A-Za-z0-9]/.test(next)) {
        i += 1;
        continue;
      }
    }

    // Escaped punctuation \* \_ \[
    if (ch === "\\" && i + 1 < n && /[*_`~[\]()#+\-.!>]/.test(markdown[i + 1])) {
      push(markdown[i + 1], i, i + 2);
      i += 2;
      continue;
    }

    push(ch, i, i + 1);
    i++;
  }

  return { plain: chars.join(""), starts, ends };
}

/** Normalize whitespace runs into single spaces while keeping index mapping back to `text`. */
function normalizeWithMap(text: string): { norm: string; toOrigStart: number[]; toOrigEnd: number[] } {
  const out: string[] = [];
  const toOrigStart: number[] = [];
  const toOrigEnd: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      const s = i;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (out.length > 0) {
        out.push(" ");
        toOrigStart.push(s);
        toOrigEnd.push(i);
      }
    } else {
      out.push(text[i]);
      toOrigStart.push(i);
      toOrigEnd.push(i + 1);
      i++;
    }
  }
  while (out.length > 0 && out[out.length - 1] === " ") {
    out.pop();
    toOrigStart.pop();
    toOrigEnd.pop();
  }
  return { norm: out.join(""), toOrigStart, toOrigEnd };
}

/** Expand a raw range to absorb symmetric inline wrappers like **...**, *...*, `...` if both sides hug it. */
function absorbSymmetricWrappers(markdown: string, start: number, end: number): TextRange {
  let s = start;
  let e = end;
  for (const wrap of ["**", "__", "~~", "*", "_", "`"]) {
    const w = wrap.length;
    if (s >= w && e + w <= markdown.length && markdown.slice(s - w, s) === wrap && markdown.slice(e, e + w) === wrap) {
      s -= w;
      e += w;
    }
  }
  return { start: s, end: e };
}

/**
 * Find the exact `[start, end)` range in `markdown` corresponding to `selectedText`
 * (which may come from the rendered HTML preview, where markdown syntax was stripped).
 * Optional `contextBefore` / `contextAfter` disambiguates repeated phrases.
 */
export function findSelectionRange(
  markdown: string,
  selectedText: string,
  contextBefore = "",
  contextAfter = ""
): TextRange | null {
  const needle = selectedText.trim();
  if (!needle) return null;

  // 1. Direct exact occurrences in raw markdown.
  const exactHits: TextRange[] = [];
  let from = 0;
  while (from <= markdown.length) {
    const idx = markdown.indexOf(needle, from);
    if (idx === -1) break;
    exactHits.push({ start: idx, end: idx + needle.length });
    from = idx + 1;
  }
  if (exactHits.length === 1) return exactHits[0];
  if (exactHits.length > 1) return pickBestByContext(markdown, exactHits, contextBefore, contextAfter);

  // 2. Match against stripped plain text with whitespace normalized.
  const stripped = stripMarkdownWithMap(markdown);
  const hay = normalizeWithMap(stripped.plain);
  const normNeedle = normalizeWithMap(needle).norm;
  if (!normNeedle) return null;

  const hits: TextRange[] = [];
  let pos = 0;
  while (pos <= hay.norm.length) {
    const idx = hay.norm.indexOf(normNeedle, pos);
    if (idx === -1) break;
    const plainStart = hay.toOrigStart[idx];
    const plainEnd = hay.toOrigEnd[idx + normNeedle.length - 1];
    const rawStart = stripped.starts[plainStart];
    const rawEnd = stripped.ends[plainEnd - 1];
    if (rawStart !== undefined && rawEnd !== undefined && rawEnd > rawStart) {
      hits.push(absorbSymmetricWrappers(markdown, rawStart, rawEnd));
    }
    pos = idx + 1;
  }
  if (hits.length === 0) return null;
  if (hits.length === 1) return hits[0];
  return pickBestByContext(markdown, hits, contextBefore, contextAfter);
}

function pickBestByContext(markdown: string, hits: TextRange[], before: string, after: string): TextRange {
  const normBefore = before.replace(/\s+/g, " ").trim().slice(-40);
  const normAfter = after.replace(/\s+/g, " ").trim().slice(0, 40);
  let best = hits[0];
  let bestScore = -1;
  for (const hit of hits) {
    const leftRaw = stripMarkdownWithMap(markdown.slice(Math.max(0, hit.start - 100), hit.start)).plain;
    const rightRaw = stripMarkdownWithMap(markdown.slice(hit.end, Math.min(markdown.length, hit.end + 100))).plain;
    const left = leftRaw.replace(/\s+/g, " ").trim();
    const right = rightRaw.replace(/\s+/g, " ").trim();
    let score = 0;
    if (normBefore && left.endsWith(normBefore)) score += normBefore.length + 10;
    else if (normBefore) {
      const tail = normBefore.slice(-15);
      if (tail && left.endsWith(tail)) score += tail.length;
    }
    if (normAfter && right.startsWith(normAfter)) score += normAfter.length + 10;
    else if (normAfter) {
      const head = normAfter.slice(0, 15);
      if (head && right.startsWith(head)) score += head.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = hit;
    }
  }
  return best;
}

/** Splice a replacement passage cleanly into `content` at `range`. */
export function spliceEdit(content: string, range: TextRange, replacement: string): string {
  const start = Math.max(0, Math.min(range.start, content.length));
  const end = Math.max(start, Math.min(range.end, content.length));
  return content.slice(0, start) + replacement + content.slice(end);
}

/**
 * Build the prompt sent to the Chat AI when the user edits a highlighted
 * passage or asks to revise the whole document from the Document Editor.
 */
export function buildDocEditPrompt(
  doc: { title: string; content: string },
  instruction: string,
  selection?: { text: string }
): string {
  const cleanInstruction = instruction.trim();
  const title = doc.title.trim() || "Untitled document";
  if (selection && selection.text.trim()) {
    return [
      `Edit only the highlighted part of my document "${title}".`,
      `Instruction: ${cleanInstruction}`,
      "",
      "Highlighted part to rewrite:",
      `"""\n${selection.text}\n"""`,
      "",
      "Full document (for context — do NOT rewrite the other parts):",
      `"""\n${doc.content}\n"""`,
      "",
      "Return the replacement for ONLY the highlighted part wrapped inside <doc_edit>...</doc_edit> tags, matching the document's style and Markdown formatting. You may add one short sentence after the closing tag saying what you changed."
    ].join("\n");
  }
  return [
    `Revise my document "${title}".`,
    `Instruction: ${cleanInstruction}`,
    "",
    "Current document:",
    `"""\n${doc.content}\n"""`,
    "",
    "Return the complete updated document wrapped inside <doc_replace>...</doc_replace> tags (keep Markdown formatting and citations intact). You may add one short sentence after the closing tag summarizing what you changed."
  ].join("\n");
}

/**
 * Extract the replacement text from an AI reply to a Document Editor request.
 * Prefers explicit `<doc_edit>` / `<doc_replace>` tags; falls back cleanly to
 * the reply body when the model answers without tags.
 */
export function extractDocUpdate(
  reply: string,
  expectedMode: "selection" | "whole"
): { updated: string; kind: "selection" | "whole"; fromTag: boolean } | null {
  const trimmed = reply.trim();
  if (!trimmed) return null;

  const editMatch = trimmed.match(/<doc_edit>\s*([\s\S]*?)\s*<\/doc_edit>/i);
  if (editMatch && editMatch[1].trim()) {
    return { updated: unwrapOuterFence(editMatch[1].trim()), kind: "selection", fromTag: true };
  }
  const replaceMatch = trimmed.match(/<doc_replace>\s*([\s\S]*?)\s*<\/doc_replace>/i);
  if (replaceMatch && replaceMatch[1].trim()) {
    return { updated: unwrapOuterFence(replaceMatch[1].trim()), kind: "whole", fromTag: true };
  }

  // Fallback: model omitted tags. Strip a single fenced block if it wrapped the whole reply.
  const cleaned = unwrapOuterFence(trimmed);
  if (!cleaned) return null;
  return { updated: cleaned, kind: expectedMode, fromTag: false };
}

/** Clean display of `<doc_edit>` / `<doc_replace>` tags inside the chat transcript. */
export function stripDocTagsForDisplay(text: string): string {
  return text
    .replace(/<doc_edit>\s*([\s\S]*?)\s*<\/doc_edit>/gi, "$1")
    .replace(/<doc_replace>\s*([\s\S]*?)\s*<\/doc_replace>/gi, "$1");
}

function unwrapOuterFence(text: string): string {
  const match = text.match(/^```(?:markdown|md|text)?\r?\n([\s\S]*?)\r?\n```$/i);
  return match ? match[1].trim() : text;
}

/** Bounded Undo / Redo history for a document's text. */
export class DocHistory {
  private stack: string[] = [];
  private cursor = -1;
  private readonly max: number;

  constructor(initial?: string, max = 40) {
    this.max = max;
    if (initial !== undefined) {
      this.stack.push(initial);
      this.cursor = 0;
    }
  }

  reset(content: string): void {
    this.stack = [content];
    this.cursor = 0;
  }

  push(content: string): void {
    if (this.cursor >= 0 && this.stack[this.cursor] === content) return;
    this.stack = this.stack.slice(0, this.cursor + 1);
    this.stack.push(content);
    if (this.stack.length > this.max) {
      this.stack.shift();
    }
    this.cursor = this.stack.length - 1;
  }

  canUndo(): boolean {
    return this.cursor > 0;
  }

  canRedo(): boolean {
    return this.cursor >= 0 && this.cursor < this.stack.length - 1;
  }

  undo(): string | null {
    if (!this.canUndo()) return null;
    this.cursor--;
    return this.stack[this.cursor];
  }

  redo(): string | null {
    if (!this.canRedo()) return null;
    this.cursor++;
    return this.stack[this.cursor];
  }

  current(): string {
    return this.cursor >= 0 ? this.stack[this.cursor] : "";
  }

  versionInfo(): { version: number; total: number } {
    return { version: this.cursor + 1, total: this.stack.length };
  }
}
