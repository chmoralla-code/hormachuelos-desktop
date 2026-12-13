import { showToast } from "./toast";
import "./copy-code.css";

/**
 * The copy button over a fenced code block in the AI's replies (markdown.ts
 * marks the block `.code-block` with a `.code-copy` button). A press copies
 * the block's exact text - a file path, a command, a SQL statement - and the
 * button shows a tick for a beat. One delegated listener covers every block,
 * including ones streamed in later, so nothing needs re-wiring per reply.
 */

const CHECK_GLYPH =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 6 9 17l-5-5"/></svg>';

const COPY_GLYPH =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

function copyTextFor(button: HTMLElement): string {
  // A code block copies its whole `<pre>`; a table cell copies its own text.
  // The button's glyph is an SVG with no text, so a cell's textContent is just
  // the value. textContent keeps newlines and loses nothing to HTML escaping.
  const pre = button.closest(".code-block")?.querySelector("pre");
  if (pre) return pre.textContent ?? "";
  const cell = button.closest("td, th");
  if (cell) return (cell.textContent ?? "").trim();
  return "";
}

async function copyBlock(button: HTMLButtonElement) {
  const text = copyTextFor(button);
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    showToast("Could not copy to clipboard", true);
    return;
  }
  if (button.classList.contains("copied")) return;
  button.classList.add("copied");
  button.title = "Copied";
  button.innerHTML = CHECK_GLYPH;
  window.setTimeout(() => {
    button.classList.remove("copied");
    button.title = "Copy";
    button.innerHTML = COPY_GLYPH;
  }, 1200);
}

/** Start answering presses on code-block copy buttons. Call once. */
export function installCodeCopy() {
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button.code-copy");
    if (!button) return;
    event.preventDefault();
    void copyBlock(button);
  });
}
