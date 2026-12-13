// The whole screen as an array of rows: given the state, the width and the
// height it hands back exactly the lines to print. Pure, so --selftest can
// render a frame without a terminal attached.
//
// The arrangement follows the reference window: on a fresh session the
// wordmark sits in the middle of the screen with the composer just under it,
// the folder and the key hints on the row below; the version floats at the
// bottom right above the status strip. Once a session has entries, the
// transcript fills from the top and the composer drops to the bottom.
// Overlays (the command palette, the pickers) float above the composer.

import {
  THEME,
  fg,
  bg,
  bold,
  dim,
  width,
  clip,
  pad,
  renderMarkdown,
  wrapPlain,
  safeText,
  logoLines,
  letterSpaced
} from "./render.mjs";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function spinnerFrame(step) {
  return SPINNER[Math.abs(Math.trunc(step)) % SPINNER.length];
}

function caretCell(ch) {
  return bg(THEME.blue, fg("#0b1220", ch));
}

// ── transcript entries ────────────────────────────────────────────────────

function entryLines(entry, contentWidth) {
  const version = entry.version ?? 0;
  if (entry._cache && entry._cache.width === contentWidth && entry._cache.version === version) {
    return entry._cache.lines;
  }

  const lines = [];
  if (entry.kind === "user") {
    const wrapped = wrapPlain(entry.content, contentWidth - 2);
    wrapped.forEach((line, index) => {
      lines.push(index === 0 ? `${fg(THEME.blue, "›")} ${fg(THEME.bright, line)}` : `  ${fg(THEME.bright, line)}`);
    });
  } else if (entry.kind === "assistant") {
    if (entry.streaming && !entry.content) {
      lines.push(`${fg(THEME.dim, "◐")} ${fg(THEME.text, "Analyzing…")}`);
      if (entry.reasoning) {
        const tail = wrapPlain(entry.reasoning.trim(), Math.max(16, contentWidth - 2)).slice(-6);
        for (const line of tail) lines.push(`  ${dim(line)}`);
      }
    } else {
      lines.push(...renderMarkdown(entry.content, contentWidth));
      if (entry.streaming && lines.length) lines[lines.length - 1] += fg(THEME.dim, "▍");
    }
    if (entry.error) {
      if (lines.length) lines.push("");
      for (const line of wrapPlain(entry.error, Math.max(16, contentWidth - 2))) {
        lines.push(`${fg(THEME.red, "✕")} ${fg(THEME.red, line)}`);
      }
    }
  } else if (entry.kind === "tool") {
    // One plain action: a geometric glyph, a verb, the file or command.
    const tone = entry.status === "error" ? THEME.red : entry.status === "running" ? THEME.bright : THEME.dim;
    wrapPlain(entry.label ?? "", contentWidth).forEach((line, index) => {
      lines.push(index === 0 ? fg(tone, line) : `  ${fg(tone, line)}`);
    });
  } else if (entry.kind === "card") {
    const bar = fg(entry.tone === "error" ? THEME.red : entry.tone === "success" ? THEME.green : THEME.faint, "▏");
    for (const line of renderMarkdown(entry.content, Math.max(16, contentWidth - 2))) {
      lines.push(line === "" ? "" : `${bar} ${line}`);
    }
  } else {
    // A one-line note from the CLI itself.
    const color = entry.tone === "error" ? THEME.red : entry.tone === "success" ? THEME.green : THEME.dim;
    for (const line of wrapPlain(entry.content, Math.max(16, contentWidth - 2))) {
      lines.push(`${fg(color, "·")} ${fg(color, line)}`);
    }
  }

  entry._cache = { width: contentWidth, version, lines };
  return lines;
}

// ── overlays ──────────────────────────────────────────────────────────────

function overlayLines(overlay, contentWidth, maxRows) {
  // A tool's question options and the server's labels are outside text too.
  const items = (overlay.items ?? []).map((item) => ({
    ...item,
    label: safeText(item.label),
    description: safeText(item.description),
    right: safeText(item.right)
  }));
  if (!items.length) {
    return [` ${dim(overlay.emptyText ?? "nothing matches")}`];
  }
  const height = Math.max(1, maxRows);
  let start = 0;
  if (items.length > height) {
    start = Math.max(0, Math.min(items.length - height, overlay.index - Math.floor(height / 2)));
  }
  const labelWidth =
    overlay.kind === "palette" ? Math.min(26, Math.max(...items.map((item) => width(item.label))) + 3) : 0;

  const lines = [];
  for (let at = start; at < Math.min(items.length, start + height); at += 1) {
    const item = items[at];
    const selected = at === overlay.index;
    if (overlay.kind === "palette") {
      if (selected) {
        const row = ` ${bold(fg("#ffffff", pad(item.label, labelWidth)))}${fg("#c7ddff", item.description ?? "")}`;
        lines.push(bg(THEME.blueDeep, pad(clip(row, contentWidth), contentWidth)));
      } else {
        lines.push(clip(` ${fg(THEME.text, pad(item.label, labelWidth))}${fg(THEME.dim, item.description ?? "")}`, contentWidth));
      }
      continue;
    }
    const marker = item.current ? fg(THEME.green, "●") : " ";
    const right = item.right ?? "";
    const gap = Math.max(1, contentWidth - 4 - width(item.label) - width(right));
    if (selected) {
      const row = ` ${fg(THEME.green, item.current ? "●" : " ")} ${fg("#ffffff", item.label)}${" ".repeat(gap)}${fg("#c7ddff", right)}`;
      lines.push(bg(THEME.blueDeep, pad(clip(row, contentWidth), contentWidth)));
    } else {
      lines.push(clip(` ${marker} ${fg(THEME.text, item.label)}${" ".repeat(gap)}${fg(THEME.dim, right)}`, contentWidth));
    }
  }
  return lines;
}

// ── pieces of the frame ───────────────────────────────────────────────────

function middleTruncate(text, max) {
  const value = String(text ?? "");
  if (max <= 0) return "";
  if (width(value) <= max) return value;
  if (max <= 6) return value.slice(0, Math.max(0, max - 1)) + "…";
  const keepFront = Math.max(2, Math.floor((max - 3) * 0.35));
  const keepBack = Math.max(2, max - 3 - keepFront);
  return `${value.slice(0, keepFront)}...${value.slice(value.length - keepBack)}`;
}

// The composer, drawn the way the reference draws it: a blue rail, the input
// row, then the model and the effort on the row below, all on the panel.
function composerRows(state, inner) {
  const draft = String(state.draft ?? "");
  const caret = Math.max(0, Math.min(state.caret ?? draft.length, draft.length));
  let shown = draft;
  let shownCaret = caret;
  const budget = Math.max(8, inner - 4);
  if (draft.length > budget) {
    const startAt = Math.max(0, Math.min(caret - (budget - 2), draft.length - budget));
    shown = (startAt > 0 ? "…" : "") + draft.slice(startAt, startAt + budget - (startAt > 0 ? 1 : 0));
    shownCaret = caret - startAt + (startAt > 0 ? 1 : 0);
  }
  let text;
  if (!shown) {
    if (state.overlay) {
      text = caretCell(" ");
    } else if (state.connecting) {
      // The connect screen's key field: an empty field with a cursor and the
      // provider's name, so the user knows which key is about to be pasted.
      text = caretCell(" ") + fg(THEME.bright, `Paste the ${state.connectProvider || "provider"} key, then press enter`);
    } else if (state.question) {
      // A tool is asking something: the composer becomes the answer field.
      text = caretCell(" ") + fg(THEME.bright, "Type your answer…");
    } else {
      // The placeholder keeps a cursor block on its first letter and trails a
      // sample question in quotes, exactly like the reference window.
      const placeholder = "Ask anything…";
      text =
        caretCell(placeholder[0]) +
        fg(THEME.bright, placeholder.slice(1)) +
        "  " +
        dim(`"${state.samplePrompt ?? "Explain this error"}"`);
    }
  } else {
    // A key being pasted is drawn as dots. The terminal's scrollback, a screen
    // recording or someone walking past must never carry the secret.
    const body = state.connecting ? "•".repeat([...shown].length) : shown;
    text =
      fg(THEME.bright, body.slice(0, shownCaret)) +
      caretCell(body[shownCaret] ?? " ") +
      fg(THEME.bright, body.slice(shownCaret + 1));
  }
  const input = ` ${fg(THEME.blue, "▌")} ${bg(THEME.panel, pad(clip(`${text} `, inner), inner))}`;

  const effortColor =
    { low: THEME.dim, medium: THEME.dim, high: THEME.amber, max: THEME.orange }[state.effort] ?? THEME.dim;
  const effort = String(state.effortLabel ?? "").toLowerCase();
  const statusLeft = `${fg(THEME.blue, "Chat")} ${dim("auto")} ${fg(THEME.faint, "·")} ${fg(
    THEME.bright,
    state.modelLabel ?? ""
  )}${state.modelContext ? ` ${fg(THEME.dim, state.modelContext)}` : ""} ${fg(THEME.faint, "·")} ${fg(
    effortColor,
    effort
  )}`;
  const statusRight = state.busyNote
    ? fg(THEME.dim, safeText(state.busyNote))
    : state.busy
      ? `${fg(THEME.dim, "◐")} ${fg(THEME.text, `${state.busyPhase ?? "thinking"}…`)}`
      : "";
  const statusGap = Math.max(1, inner - width(statusLeft) - width(statusRight) - 1);
  const status = ` ${fg(THEME.blue, "▌")} ${bg(
    THEME.panel,
    pad(clip(`${statusLeft}${" ".repeat(statusGap)}${statusRight}`, inner), inner)
  )}`;
  return [input, status];
}

function hintPairs(state) {
  if (state.loginActive) return [["esc", "cancel"]];
  if (state.question) return [["enter", "answer"], ["esc", "skip"]];
  if (state.overlay) {
    return [
      ["↑↓", "choose"],
      ["enter", state.overlay.kind === "palette" ? "run" : "select"],
      ["esc", state.overlay.kind === "ask" ? "skip" : "close"]
    ];
  }
  if (state.busy) return [["ctrl+c", "stop"]];
  return [
    ["/", "commands"],
    ["ctrl+c", "exit"]
  ];
}

// The reference keeps the folder on the left of this row and the keys on the
// right, with the keys in white and what they do dimmed.
function hintRow(state, W) {
  const hints = hintPairs(state)
    .map(([key, action]) => `${fg(THEME.bright, key)} ${dim(action)}`)
    .join("   ");
  const room = Math.max(0, W - 4 - width(hints));
  const path = middleTruncate(state.cwd ?? state.folder ?? "", room);
  const gap = Math.max(1, W - 2 - width(path) - width(hints));
  return clip(` ${fg(THEME.dim, path)}${" ".repeat(gap)}${hints} `, W);
}

// ── the frame ─────────────────────────────────────────────────────────────

export function renderFrame(state, width_, height_) {
  const W = Math.max(40, Math.trunc(width_) || 100);
  const H = Math.max(12, Math.trunc(height_) || 30);
  const rows = new Array(H).fill("");

  const rowStrip = H - 1;
  const rowVersion = H - 2;
  const rowHints = H - 3;
  const rowStatus = H - 4;
  const rowInput = H - 5;
  const rowSpacer = H - 6;
  const contentWidth = Math.max(24, W - 2);
  const inner = Math.max(10, W - 3);
  const [inputRow, statusRow] = composerRows(state, inner);

  // Transcript blocks, with the overlay sized before the transcript is cut.
  const blocks = [];
  for (const entry of state.entries ?? []) {
    if (blocks.length) blocks.push("");
    blocks.push(...entryLines(entry, contentWidth));
  }

  const bare = !blocks.length && !state.overlay;
  const contentTop = bare ? 0 : 1;
  const contentBottom = (bare ? rowVersion : rowSpacer) - 1;

  let overlayRows = 0;
  if (state.overlay) {
    const ceiling = Math.max(1, contentBottom - contentTop - 2);
    const wanted = (state.overlay.items?.length ?? 0) || 1;
    overlayRows = Math.min(ceiling, wanted);
  }
  const transcriptBottom = state.overlay ? contentBottom - overlayRows : contentBottom;
  const transcriptHeight = Math.max(0, transcriptBottom - contentTop + 1);

  if (bare) {
    // A fresh session, laid out like the reference window: the wordmark in the
    // middle of the screen, the composer right under it, the folder and the
    // keys on the row below, then open space down to the bottom.
    let mark = logoLines();
    if (!mark.length || width(mark[0]) > contentWidth || rowVersion < mark.length + 6) mark = [];
    if (!mark.length) mark = [fg(THEME.dim, letterSpaced(state.brand ?? "HORMACHUELOS"))];
    const command = state.signedIn
      ? `${fg(THEME.blue, "/update")} ${fg(THEME.dim, `v${state.version ?? ""}`.trim())}`
      : `${fg(THEME.blue, "/login")} ${fg(THEME.dim, "sign in to this PC")}`;
    const clusterHeight = mark.length + 6;
    const start = Math.max(0, Math.floor((rowVersion - clusterHeight) / 2));
    const put = (at, line) => {
      if (at >= 0 && at < rowVersion) rows[at] = line;
    };
    const center = (line) => " ".repeat(Math.max(1, Math.floor((W - width(line)) / 2))) + line;
    mark.forEach((line, index) => put(start + index, center(line)));
    put(start + mark.length + 1, center(command));
    put(start + mark.length + 3, inputRow);
    put(start + mark.length + 4, statusRow);
    put(start + mark.length + 5, hintRow(state, W));
  } else if (transcriptHeight > 0) {
    let start = 0;
    if (blocks.length > transcriptHeight) {
      const maxScroll = blocks.length - transcriptHeight;
      const scroll = Math.max(0, Math.min(state.scroll ?? 0, maxScroll));
      start = maxScroll - scroll;
    } else {
      start = 0;
    }
    const visible = blocks.slice(start, start + transcriptHeight);
    const topPad = Math.max(0, transcriptHeight - visible.length);
    visible.forEach((line, index) => {
      rows[contentTop + topPad + index] = clip(` ${line}`, W);
    });
  }

  if (state.overlay) {
    const overlayTop = contentBottom - overlayRows + 1;
    overlayLines(state.overlay, contentWidth, overlayRows).forEach((line, index) => {
      const at = overlayTop + index;
      if (at >= contentTop && at <= contentBottom) rows[at] = clip(` ${line}`, W);
    });
  }

  if (state.overlay) {
    rows[rowSpacer] = state.overlay.spacerNote ? clip(` ${dim(state.overlay.spacerNote)}`, W) : "";
  }

  // ── the top bar (only once a session is on screen) ──────────────────────
  if (!bare) {
    const brand = W >= 64 ? letterSpaced(state.brand ?? "HORMACHUELOS") : (state.brand ?? "HORMACHUELOS");
    const spinner = state.busy ? fg(THEME.violet, spinnerFrame(state.spinnerStep)) : fg(THEME.faint, "◈");
    const brandLeft = `${spinner} ${fg(THEME.dim, brand)}`;
    const brandRight = state.signedIn ? fg(THEME.faint, state.email ?? "") : "";
    rows[0] = clip(
      brandLeft + " ".repeat(Math.max(1, W - 2 - width(brandLeft) - width(brandRight))) + brandRight,
      W
    );
  }

  // ── the composer (already placed mid-screen on a bare session) ──────────
  if (!bare) {
    rows[rowInput] = inputRow;
    rows[rowStatus] = statusRow;
    rows[rowHints] = hintRow(state, W);
  }

  // ── the version, then the status strip along the bottom ─────────────────
  const version = `v${state.version ?? ""}`.trim();
  rows[rowVersion] = " ".repeat(Math.max(0, W - width(version) - 2)) + fg(THEME.dim, version);
  const dot = state.signedIn ? fg(THEME.green, "●") : fg(THEME.faint, "●");
  const strip = ` ${dot} ${fg(THEME.text, state.usageLabel ?? "")}  ${fg(THEME.blue, state.usageCommand ?? "")}`;
  rows[rowStrip] = bg(THEME.panel, pad(clip(strip, W), W));

  return rows;
}
