/**
 * Visual auto-correction feedback for the composer's microphone:
 * - Subtle traveling sheen along the composer border while Stage 3 AI polish runs (~200 ms).
 * - Word-level LCS diff overlay aligned pixel-for-pixel over `.composer-input` that
 *   ripples a soft blue/mint shimmer ONLY across the exact words or grammar that changed.
 * - Sleek unobtrusive "Auto-corrected · Undo" micro-pill that vanishes on typing or after 2.8 s.
 */

export interface DiffPiece {
  text: string;
  changed: boolean;
}

/**
 * Split text into alternating word/non-word tokens and compute a compact LCS diff
 * so only words that were actually added, replaced, re-capitalized, or re-punctuated
 * light up in the highlight overlay.
 */
export function diffCorrectedWords(before: string, after: string): DiffPiece[] {
  if (before === after) return [{ text: after, changed: false }];
  const split = (str: string) => str.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*|\s+|[^\p{L}\p{N}\s]+/gu) ?? [];
  const a = split(before);
  const b = split(after);

  // Guard against huge pastes: fall back to whole-slice highlight past 160 tokens.
  if (a.length * b.length > 25_000) {
    return [{ text: after, changed: true }];
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffPiece[] = [];
  let i = 0;
  let j = 0;
  while (j < n) {
    if (i < m && a[i] === b[j]) {
      out.push({ text: b[j], changed: false });
      i++;
      j++;
    } else if (i < m && dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      // Pure whitespace between unchanged words doesn't need its own pill glow.
      const isSpace = /^\s+$/.test(b[j]);
      out.push({ text: b[j], changed: !isSpace });
      j++;
    }
  }

  // Merge adjacent pieces with the same changed state for clean DOM spans.
  const merged: DiffPiece[] = [];
  for (const piece of out) {
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === piece.changed) prev.text += piece.text;
    else merged.push({ ...piece });
  }
  return merged;
}

/**
 * Pull up to ~16 unique project/technical/file tokens from the visible chat transcript
 * so the AI auto-corrector knows exact spellings of filenames, libraries, and product names.
 */
export function extractConversationHints(transcript: HTMLElement | null): string[] {
  const hints: string[] = ["HORMACHUELOS"];
  const seen = new Set<string>(["hormachuelos"]);
  const push = (word: string) => {
    const clean = word.trim();
    if (clean.length < 3 || clean.length > 44) return;
    const key = clean.toLowerCase();
    if (seen.has(key) || hints.length >= 18) return;
    seen.add(key);
    hints.push(clean);
  };

  if (!transcript) return hints;
  // Prefer inline code spans first (exact file paths, identifiers, package names).
  const codeEls = transcript.querySelectorAll("code");
  for (let idx = codeEls.length - 1; idx >= Math.max(0, codeEls.length - 40); idx--) {
    const raw = (codeEls[idx].textContent ?? "").trim();
    if (!raw || /\s/.test(raw)) continue;
    const base = raw.split(/[\\/]/).pop() ?? raw;
    push(base);
  }

  // Also scan the latest visible text for CamelCase / dotted / hyphenated technical terms.
  const tailText = (transcript.textContent ?? "").slice(-2400);
  const techMatches = tailText.match(/\b(?:[A-Z][a-z]+[A-Z][A-Za-z0-9]*|[a-zA-Z0-9_-]+\.(?:ts|tsx|js|mjs|css|html|json|rs|py|sql)|[A-Z]{3,}[A-Za-z0-9]*)\b/g);
  if (techMatches) {
    for (let idx = techMatches.length - 1; idx >= 0 && hints.length < 18; idx--) {
      push(techMatches[idx]);
    }
  }
  return hints;
}

export interface CorrectionEffectHandle {
  clear(): void;
}

/** Toggle the subtle composer border sheen while Stage 3 AI polish is running. */
export function setPolishingState(composer: HTMLElement | null, on: boolean) {
  composer?.classList.toggle("is-mic-polishing", on);
}

/**
 * Render a pixel-aligned transparent mirror over `input` that briefly illuminates ONLY
 * the exact corrected words with a soft rippled glow, plus an unobtrusive Undo micro-pill.
 */
export function showCorrectionEffect(options: {
  composer: HTMLElement;
  field: HTMLElement;
  input: HTMLTextAreaElement;
  rangeStart: number;
  oldSlice: string;
  newSlice: string;
  onUndo: () => void;
}): CorrectionEffectHandle {
  const { composer, field, input, rangeStart, oldSlice, newSlice, onUndo } = options;
  const full = input.value;
  const prefix = full.slice(0, rangeStart);
  const suffix = full.slice(rangeStart + newSlice.length);
  const pieces = diffCorrectedWords(oldSlice, newSlice);
  const hasVisibleHighlight = pieces.some((p) => p.changed);

  let disposed = false;
  let mirror: HTMLDivElement | null = null;
  let badge: HTMLDivElement | null = null;
  let mirrorTimer = 0;
  let badgeTimer = 0;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    window.clearTimeout(mirrorTimer);
    window.clearTimeout(badgeTimer);
    input.removeEventListener("input", onUserInteract);
    input.removeEventListener("scroll", syncScroll);
    mirror?.remove();
    badge?.remove();
    mirror = null;
    badge = null;
  };

  const onUserInteract = () => cleanup();

  const syncScroll = () => {
    if (mirror) mirror.scrollTop = input.scrollTop;
  };

  if (hasVisibleHighlight) {
    const cs = window.getComputedStyle(input);
    mirror = document.createElement("div");
    mirror.className = "mic-fx-mirror";
    mirror.setAttribute("aria-hidden", "true");
    mirror.style.font = cs.font;
    mirror.style.fontSize = cs.fontSize;
    mirror.style.fontFamily = cs.fontFamily;
    mirror.style.fontWeight = cs.fontWeight;
    mirror.style.lineHeight = cs.lineHeight;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.padding = cs.padding;
    mirror.style.borderWidth = cs.borderWidth;
    mirror.style.borderStyle = "solid";
    mirror.style.borderColor = "transparent";
    mirror.style.width = `${input.clientWidth}px`;
    mirror.style.height = `${input.clientHeight}px`;
    mirror.style.top = `${input.offsetTop}px`;
    mirror.style.left = `${input.offsetLeft}px`;

    const addPlain = (txt: string) => {
      if (!txt) return;
      const span = document.createElement("span");
      span.className = "mic-fx-plain";
      span.textContent = txt;
      mirror!.appendChild(span);
    };

    addPlain(prefix);
    let highlightIdx = 0;
    for (const piece of pieces) {
      if (!piece.changed) {
        addPlain(piece.text);
        continue;
      }
      const mark = document.createElement("mark");
      mark.className = "mic-fx-word";
      mark.style.animationDelay = `${Math.min(260, highlightIdx * 28)}ms`;
      mark.textContent = piece.text;
      mirror.appendChild(mark);
      highlightIdx++;
    }
    addPlain(suffix);

    field.appendChild(mirror);
    mirror.scrollTop = input.scrollTop;

    mirrorTimer = window.setTimeout(() => {
      mirror?.remove();
      mirror = null;
    }, 1150);
  }

  const inner = composer.querySelector<HTMLElement>(".composer-inner") ?? composer;
  badge = document.createElement("div");
  badge.className = "mic-fx-badge";
  badge.setAttribute("role", "status");

  const dot = document.createElement("span");
  dot.className = "mic-fx-spark";
  dot.textContent = "✦";

  const label = document.createElement("span");
  label.textContent = "Auto-corrected";

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "mic-fx-undo";
  undoBtn.textContent = "Undo";
  undoBtn.addEventListener("mousedown", (e) => e.preventDefault());
  undoBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    cleanup();
    onUndo();
  });

  badge.append(dot, label, undoBtn);
  inner.appendChild(badge);

  input.addEventListener("input", onUserInteract);
  input.addEventListener("scroll", syncScroll);

  badgeTimer = window.setTimeout(() => {
    if (!badge) return;
    badge.classList.add("is-fading");
    window.setTimeout(() => cleanup(), 240);
  }, 2800);

  return { clear: cleanup };
}
