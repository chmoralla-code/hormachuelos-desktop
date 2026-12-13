/**
 * A saved chat as a Markdown file: the title, then each message under "You" or
 * "AI". Only what was said is written - the AI's thinking, its tool steps and
 * its pictures stay in the app. No imports, so it can be tested on its own.
 */

/** The parts of a stored thread the export reads (main.ts StoredThread). */
export interface ExportThread {
  title?: string;
  messages?: Array<{
    role: string;
    text?: string;
    attachments?: Array<{ name?: string; kind?: string; mime?: string; path?: string; previewDataUrl?: string }> | null;
    segments?: Array<{ kind?: string; text?: string; path?: string; dataUrl?: string; prompt?: string }> | null;
  }>;
}

function stripDocTags(text: string): string {
  return text
    .replace(/<doc-update(?:\s+[^>]*)?>[\s\S]*?<\/doc-update>/gi, "")
    .replace(/<doc_edit(?:\s+[^>]*)?>\s*([\s\S]*?)\s*<\/doc_edit>/gi, "$1")
    .replace(/<doc_replace(?:\s+[^>]*)?>\s*([\s\S]*?)\s*<\/doc_replace>/gi, "$1")
    .trim();
}

/** Allow only local image paths, safe inline raster data URLs, or blob URLs in PDF export. */
export function isSafePrintImageSrc(src: string): boolean {
  const clean = (src ?? "").trim();
  if (!clean) return false;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(clean)) return true;
  if (/^blob:/i.test(clean)) return true;
  // Local Windows drive paths (`C:\...` or `C:/...`), UNC/POSIX paths (`/foo`, `./foo`), no network schemes.
  if (/^[a-zA-Z]:[\\/]/.test(clean)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) return false;
  return true;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** What one message said: its text, or for a reply saved in pieces, the text pieces. */
function said(message: NonNullable<ExportThread["messages"]>[number]): string {
  const text = stripDocTags(message.text ?? "");
  if (text) return text;
  return (message.segments ?? [])
    .filter((segment) => segment.kind === "text" && segment.text)
    .map((segment) => stripDocTags(segment.text!))
    .filter(Boolean)
    .join("\n\n");
}

/** Pictures attached to or generated inside one thread message. */
export function threadMessageImages(
  message: NonNullable<ExportThread["messages"]>[number]
): Array<{ src: string; alt: string }> {
  const images: Array<{ src: string; alt: string }> = [];
  const seen = new Set<string>();
  const add = (src: string | undefined, alt: string) => {
    const clean = (src ?? "").trim();
    if (!clean || !isSafePrintImageSrc(clean) || seen.has(clean)) return;
    seen.add(clean);
    images.push({ src: clean, alt });
  };
  for (const att of message.attachments ?? []) {
    if (att.kind === "image" || att.mime?.startsWith("image/")) {
      add(att.previewDataUrl || att.path, att.name || "Attached image");
    }
  }
  for (const seg of message.segments ?? []) {
    if (seg.kind === "image") {
      add(seg.dataUrl || seg.path, seg.prompt || "Generated image");
    }
  }
  return images;
}

/** Printable HTML of an entire chat thread (text + embedded images) for Save as PDF / Print. */
export function threadPrintHtml(
  thread: ExportThread,
  day: string,
  renderMd: (markdown: string) => string,
  resolveSrc: (src: string) => string = (src) => src
): string {
  const title = (thread.title ?? "").trim() || "Chat";
  const sections: string[] = [
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="print-meta">Exported from HORMACHUELOS on ${escapeHtml(day)}.</p>`
  ];
  for (const message of thread.messages ?? []) {
    const body = said(message);
    const imgs = threadMessageImages(message);
    if (!body && imgs.length === 0) continue;
    const role = message.role === "user" ? "You" : "AI";
    const bodyHtml = body ? renderMd(body) : "";
    const imgsHtml = imgs
      .map((img) => `<img class="print-img" src="${escapeHtml(resolveSrc(img.src))}" alt="${escapeHtml(img.alt)}" />`)
      .join("");
    sections.push(`<section class="print-turn"><h2>${role}</h2>${bodyHtml}${imgsHtml}</section>`);
  }
  return sections.join("");
}

/** Package a Chat Mode answer or conversation cleanly so Code Mode can start building from it. */
export function buildCodeHandoff(title: string, markdown: string): { fileName: string; content: string; prompt: string } {
  const cleanTitle = (title ?? "").trim() || "Chat Plan";
  const body = stripDocTags(markdown ?? "");
  return {
    fileName: "chat-handoff.md",
    content: `# ${cleanTitle}\n\n${body}\n`,
    prompt: "Build this in Code using the attached plan from Chat Mode (chat-handoff.md)."
  };
}

/** The chat as Markdown. `day` is the export date, as the header shows it. */
export function threadMarkdown(thread: ExportThread, day: string): string {
  const title = (thread.title ?? "").trim() || "Chat";
  const parts = [`# ${title}`, `Exported from HORMACHUELOS on ${day}.`];
  for (const message of thread.messages ?? []) {
    const body = said(message);
    // A marker with nothing said (a compaction boundary) is not part of the talk.
    if (!body) continue;
    parts.push(`## ${message.role === "user" ? "You" : "AI"}\n\n${body}`);
  }
  return parts.join("\n\n") + "\n";
}

/** A file name Windows accepts, from the chat's title. */
export function exportFileName(title: string, ext = "md"): string {
  const clean = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 80)
    .trim();
  return `${clean || "chat"}.${ext}`;
}

/** Work a reply does between its words; a text piece just before one is a
 *  lead-in ("I'll check a source first"), not part of the answer. */
const WORK = new Set(["tool", "group", "subagent", "swarm"]);

/** The text pieces of a reply that make up its answer, for saving or
 *  printing it as a document: not the lead-ins to its steps, nor the notes
 *  tucked into a step group. */
export function answerPieces<T extends { kind: string; text?: string; groupId?: string }>(segments: readonly T[]): T[] {
  return segments.filter((piece, at) => {
    if (piece.kind !== "text" || piece.groupId || !piece.text?.trim()) return false;
    const next = segments.slice(at + 1).find((later) => !["thinking", "note", "plan"].includes(later.kind));
    return !next || !WORK.has(next.kind);
  });
}

/** A reply's answer as Markdown; the whole text when it has no such pieces. */
export function answerText(text: string, segments?: readonly { kind: string; text?: string; groupId?: string }[] | null): string {
  const pieces = answerPieces(segments ?? []);
  return pieces.length ? pieces.map((piece) => piece.text!.trim()).join("\n\n") : text;
}

/** A file name for one answer saved as a document: its first heading (or a
 *  bold line on its own), else its first line, without Markdown marks. */
export function answerFileName(text: string, ext: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(```|~~~)/.test(line));
  const first = lines.find((line) => /^#{1,6}\s/.test(line) || /^\*\*[^*]+\*\*$/.test(line)) ?? lines[0] ?? "";
  let words = first
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^(#{1,6}|[-*+>]|\d+[.)])\s+/, "")
    .replace(/[*_`~#[\]|]/g, "")
    .trim();
  if (words.length > 60) words = words.slice(0, 60).replace(/\s+\S*$/, "");
  return exportFileName(words || "Answer", ext);
}
