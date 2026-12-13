/** Minimal, dependency-free markdown renderer with HTML escaping. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Settings → General → Diagrams. Off prints Mermaid text as a plain code block. */
let diagramsWanted = true;

export function diagramsOn(): boolean {
  return diagramsWanted;
}

export function setDiagramsOn(on: boolean) {
  diagramsWanted = on;
}

/** A fenced block the app draws instead of printing: Mermaid diagram text. */
function isDiagram(lang: string): boolean {
  return diagramsWanted && lang.trim().toLowerCase() === "mermaid";
}

/** The clipboard glyph, drawn to match components/icons.ts `copy`. */
const COPY_GLYPH =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

/**
 * A finished fenced code block with a copy button over its top-right corner.
 * The button carries no text of its own - copy-code.ts reads the block's own
 * `<pre>` when it is pressed - so a long path, command or snippet is never
 * duplicated or re-escaped into an attribute. The language rides on `<pre>`
 * as before, so existing styling and diagram handling are untouched.
 */
function codeBlock(lang: string, code: string): string {
  return (
    `<div class="code-block">` +
    `<button class="code-copy" type="button" title="Copy" aria-label="Copy code">${COPY_GLYPH}</button>` +
    `<pre data-lang="${escapeHtml(lang)}"><code>${escapeHtml(code)}</code></pre>` +
    `</div>`
  );
}

/**
 * A finished diagram block. The text rides along in an attribute and
 * components/diagrams.ts draws it; until then (or if it cannot be drawn) the
 * text itself shows, so nothing is ever lost.
 */
function diagramBlock(code: string): string {
  return `<div class="diagram" data-diagram="${escapeHtml(code)}"><pre class="diagram-source"><code>${escapeHtml(code)}</code></pre></div>`;
}

/** A progress note for a plan diagram ("plan-progress" fence). */
function isProgress(lang: string): boolean {
  return lang.trim().toLowerCase() === "plan-progress";
}

/**
 * A plan-progress note: which boxes of a plan diagram are done and which is
 * being worked on. components/diagrams.ts draws it as a slim progress line
 * and colours the plan's own diagram from it.
 */
function progressBlock(code: string): string {
  const field = (name: string) => {
    const line = code.split("\n").find((row) => row.trim().toLowerCase().startsWith(`${name}:`));
    return line ? line.slice(line.indexOf(":") + 1).trim() : "";
  };
  const ids = (value: string) =>
    value
      .split(/[,\s]+/)
      .map((id) => id.trim())
      .filter((id) => /^[A-Za-z0-9_-]+$/.test(id))
      .join(",");
  return `<div class="plan-progress" data-plan="${escapeHtml(field("plan"))}" data-done="${escapeHtml(
    ids(field("done"))
  )}" data-doing="${escapeHtml(ids(field("doing")))}"></div>`;
}

function inline(text: string): string {
  // Strip sentinel control chars from untrusted markdown before internal placeholder encoding (C14).
  let out = escapeHtml(text).replace(/[\u0000\u0001]/g, "");
  // Code spans are lifted out before any other pass: what sits between
  // backticks is read literally, so emphasis and link rules never reach it.
  const code: string[] = [];
  out = out.replace(/`([^`]+)`/g, (_match, body: string) => {
    code.push(body);
    return `\u0000${code.length - 1}\u0000`;
  });
  // Pictures, ![what it is](path), are lifted out next so emphasis and link
  // rules never reach their paths. A file on this PC is shown as the picture
  // (chat-images.ts); a web address is only ever a link - the chat loads
  // nothing from the internet on its own.
  const pictures: string[] = [];
  // A path may hold spaces (C:\Users\Ana Cruz\photo.jpg) and may be wrapped in <>.
  out = out.replace(/!\[([^\]\u0000]*)\]\(([^)\u0000]+)\)/g, (match, alt: string, written: string) => {
    const target = written.trim().replace(/^&lt;(.*)&gt;$/, "$1").trim();
    if (!target) return match;
    pictures.push(
      /^https?:\/\//i.test(target)
        ? `<a href="${target}" target="_blank" rel="noreferrer">${alt || target}</a>`
        : `<span class="reply-picture" data-image-src="${target}" title="${alt}"><span class="reply-picture-label">Picture: ${alt || target}</span></span>`
    );
    return `\u0001${pictures.length - 1}\u0001`;
  });
  // A link to a file on this PC, [package.json](file:///C:/app/package.json)
  // or [one.ts](src/one.ts#L12), opens like a path in backticks: its label shows.
  out = out.replace(/\[([^\]\u0000\u0001]+)\]\(([^)\s\u0000\u0001]+)\)/g, (match, label: string, written: string) => {
    const path = filePathOf(written);
    if (!path) return match;
    pictures.push(
      `<code class="path-link" data-path="${path}" tabindex="0" title="${path} · click to open in File Explorer · right-click for more">${label}</code>`
    );
    return `\u0001${pictures.length - 1}\u0001`;
  });
  // Bold may hold whole *italic* pairs: **"Bible" means *ta biblia*.**
  out = out.replace(/\*\*((?:[^*]|\*[^*]+\*)+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|\W)\*([^*]+)\*/g, "$1<em>$2</em>");
  out = linkify(out);
  // Expand both sentinel placeholder maps in one pass so substituted HTML never re-expands inner placeholders (C14).
  return out.replace(/\u0000(\d+)\u0000|\u0001(\d+)\u0001/g, (_match, codeIdx?: string, picIdx?: string) => {
    if (picIdx !== undefined) return pictures[Number(picIdx)] ?? "";
    const body = code[Number(codeIdx)] ?? "";
    // A file or folder path becomes a link to it (path-links.ts).
    return looksLikePath(body)
      ? `<code class="path-link" data-path="${body}" tabindex="0" title="Click to open in File Explorer · right-click for more">${body}</code>`
      : `<code>${body}</code>`;
  });
}

/**
 * Whether a code span holds a file or folder path: absolute ("C:\Users\...",
 * "\\server\share", "~/...", "/home/..."), or relative with a folder in it
 * and a file name ("supabase/migrations/one.sql") or a closing slash
 * ("src/components/"). A line number may follow (":42"). Commands, URLs and
 * words like "and/or" stay plain code. `written` is already HTML-escaped.
 */
export function looksLikePath(written: string): boolean {
  const text = written
    .trim()
    .replace(/^(&quot;|')(.*)\1$/, "$2")
    .replace(/(:\d+){1,2}$/, "");
  if (
    text.length < 3 ||
    text.length > 400 ||
    /[\u0000-\u001f\u007f|*?]|&lt;|&gt;/.test(text) ||
    text.includes("://")
  ) {
    return false;
  }
  if (/^[A-Za-z]:[\\/]/.test(text)) return true;
  if (/^\\\\[^\\\s]/.test(text)) return true;
  if (/^~[\\/]\S/.test(text)) return true;
  if (/^\/(home|Users|Volumes|usr|etc|var|opt|tmp|mnt|srv|root|media|Applications|Library)(\/|$)/.test(text)) return true;
  if (/\s/.test(text) || !/[\\/]/.test(text)) return false;
  const parts = text.split(/[\\/]/);
  const last = parts[parts.length - 1];
  const everyPartIsAName = parts.every((part, at) =>
    part === "" ? at === parts.length - 1 : /^[\w.@()+-]+$/.test(part)
  );
  if (!everyPartIsAName) return false;
  return last === "" || /\.[A-Za-z0-9]{1,10}$/.test(last);
}

/**
 * The file path a markdown link points at, or null for anything else (web
 * addresses stay links). Takes file:// URLs and plain paths; "#L12" / "#l12" / "#L12C5"
 * becomes ":12". `written` is already HTML-escaped, and so is the result.
 */
export function filePathOf(written: string): string | null {
  let target = written.replace(/#[lL](\d+)(?:[cC]\d+)?(?:-[lL]?\d+(?:[cC]\d+)?)?$/, ":$1");
  if (/^file:\/\//i.test(target)) {
    const rest = target.slice("file://".length);
    if (rest.startsWith("/")) {
      target = rest;
    } else if (/^localhost\//i.test(rest)) {
      target = rest.slice("localhost".length);
    } else {
      // Refuse remote or lookalike file:// hosts like file://evil.com/ or file://localhost.evil.com/.
      return null;
    }
    try {
      target = decodeURIComponent(target);
    } catch {
      // A stray "%" stays as written.
    }
    if (/[\u0000-\u001f\u007f]/.test(target)) return null;
    // file:///C:/x reads as /C:/x; the drive letter starts the path.
    if (/^\/[A-Za-z]:[\\/]/.test(target)) target = target.slice(1);
    target = target.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  } else if (target.includes("://")) {
    return null;
  }
  return looksLikePath(target) ? target : null;
}

/** Markdown links and the bare URLs a model writes both become anchors. */
function linkify(text: string): string {
  return text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s\u0000\u0001]+)\)|(https?:\/\/[^\s<\u0000\u0001]+)/g,
    (match: string, label?: string, href?: string, bare?: string) => {
      if (label !== undefined && href !== undefined) {
        return `<a href="${href}" target="_blank" rel="noreferrer">${label}</a>`;
      }
      const url = bare ?? match;
      const split = splitTrailing(url);
      if (!split.url) return match;
      return `<a href="${split.url}" target="_blank" rel="noreferrer">${split.url}</a>${split.tail}`;
    }
  );
}

/**
 * A bare URL in prose keeps its punctuation: the sentence's comma or full
 * stop stays outside the link, and a closing bracket is only dropped when
 * nothing opened it.
 */
function splitTrailing(url: string): { url: string; tail: string } {
  let tail = "";
  const punctuation = url.match(/(?:&quot;|&#39;|&gt;|[.,;:!?])+$/);
  if (punctuation) {
    tail = punctuation[0];
    url = url.slice(0, -punctuation[0].length);
  }
  while (url.endsWith(")") && url.split(")").length > url.split("(").length) {
    tail = `)${tail}`;
    url = url.slice(0, -1);
  }
  return { url, tail };
}

/** Split a `| a | b |` row into trimmed cells, with the outer pipes removed. */
function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function isTableRow(line: string): boolean {
  const text = line.trim();
  return text.startsWith("|") && text.indexOf("|", 1) !== -1;
}

/** `|---|:---:|` under a header marks a GFM table; its width sets the columns. */
function isSeparatorRow(line: string): boolean {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}

function alignmentOf(cell: string): "left" | "center" | "right" | "" {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return "";
}

function cellClass(align: string): string {
  return align ? ` class="ta-${align}"` : "";
}

/**
 * Whether a table cell holds one value worth a copy button - a path, ID, key,
 * number, version or single command - rather than prose. A value has no inner
 * spaces (or is a path), so a sentence never gets a button. `plain` is the
 * cell's text with its backticks removed.
 */
function copyableValue(plain: string): boolean {
  if (plain.length < 2 || plain.length > 200) return false;
  if (looksLikePath(plain)) return true;
  if (/\s/.test(plain)) return false;
  // A plain word (a row label like "Switch") is not a value; a real value
  // carries a digit or a separator (0.3536, usage_setup_paused, pkg@1.2.3).
  if (/^[A-Za-z]+$/.test(plain)) return false;
  return /^[\w.@:/\\~+-]+$/.test(plain);
}

/** A body cell, with a copy button when it holds a single value. */
function bodyCell(text: string, align: string): string {
  const plain = text.replace(/`/g, "").trim();
  const withButton = copyableValue(plain);
  const classes = [align ? `ta-${align}` : "", withButton ? "has-copy" : ""].filter(Boolean).join(" ");
  const attr = classes ? ` class="${classes}"` : "";
  const button = withButton
    ? `<button class="code-copy cell-copy" type="button" title="Copy" aria-label="Copy value">${COPY_GLYPH}</button>`
    : "";
  return `<td${attr}>${button}${inline(text)}</td>`;
}

export function renderMarkdown(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let html = "";
  let inCode = false;
  let codeLang = "";
  let codeLines: string[] = [];
  let inList: "ul" | "ol" | null = null;

  const closeList = () => {
    if (inList) {
      html += `</${inList}>`;
      inList = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const fence = raw.match(/^```([\w-]*)\s*$/);
    if (fence) {
      if (inCode) {
        html += isDiagram(codeLang)
          ? diagramBlock(codeLines.join("\n"))
          : isProgress(codeLang)
          ? progressBlock(codeLines.join("\n"))
          : codeBlock(codeLang, codeLines.join("\n"));
        inCode = false;
        codeLines = [];
      } else {
        closeList();
        inCode = true;
        codeLang = fence[1] ?? "";
      }
      continue;
    }
    if (inCode) {
      codeLines.push(raw);
      continue;
    }
    if (isTableRow(raw) && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
      closeList();
      const header = splitRow(raw);
      const aligns = splitRow(lines[i + 1]).map(alignmentOf);
      let rows = "";
      let j = i + 2;
      while (j < lines.length && isTableRow(lines[j])) {
        const cells = splitRow(lines[j]);
        rows += `<tr>${aligns
          .map((_, c) => bodyCell(cells[c] ?? "", aligns[c]))
          .join("")}</tr>`;
        j++;
      }
      html +=
        `<table><thead><tr>${aligns
          .map((_, c) => `<th${cellClass(aligns[c])}>${inline(header[c] ?? "")}</th>`)
          .join("")}</tr></thead><tbody>${rows}</tbody></table>`;
      i = j - 1;
      continue;
    }
    const heading = raw.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1].length + 1;
      html += `<h${level}>${inline(heading[2])}</h${level}>`;
      continue;
    }
    // A divider on its own line separates sections. Three or more of the same
    // character: dashes, stars or underscores, as every markdown dialect allows.
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) {
      closeList();
      html += "<hr>";
      continue;
    }
    const ulItem = raw.match(/^\s*[-*]\s+(.*)$/);
    const olItem = raw.match(/^\s*\d+\.\s+(.*)$/);
    if (ulItem) {
      if (inList !== "ul") {
        closeList();
        html += "<ul>";
        inList = "ul";
      }
      html += `<li>${inline(ulItem[1])}</li>`;
      continue;
    }
    if (olItem) {
      if (inList !== "ol") {
        closeList();
        html += "<ol>";
        inList = "ol";
      }
      html += `<li>${inline(olItem[1])}</li>`;
      continue;
    }
    if (raw.trim() === "") {
      closeList();
      continue;
    }
    closeList();
    html += `<p>${inline(raw)}</p>`;
  }
  if (inCode) {
    // A diagram still being written: a quiet placeholder, never half a picture.
    html += isDiagram(codeLang)
      ? `<div class="diagram diagram-pending"><span class="diagram-pending-text">Drawing a diagram…</span></div>`
      : isProgress(codeLang)
      ? ""
      : `<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`;
  }
  closeList();
  return html;
}
