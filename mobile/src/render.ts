// The phone's transcript renderer. It draws the same blocks the desk shows -
// thinking rows that expand into the thought itself, tool cards with their
// arguments and result, grouped activity, notes, subagents - from the snapshot
// the PC publishes. A finished reply folds its work into one "Thought for Xs"
// row, exactly like the desktop, and leaves the narration and the answer text
// unfolded where they happened.

import { icon } from "../../src/components/icons";
import { sticker, toolSticker } from "../../src/components/stickers";
import { renderMarkdown } from "../../src/components/markdown";
import { drawDiagrams } from "../../src/components/diagrams";
import { paintPlan, type PlanItem } from "../../src/components/chat-plan";

export interface RemoteAttachment {
  name?: string;
  kind?: string;
  size?: number;
  /** Small data URL for images: the phone draws it inline. */
  preview?: string;
}

export interface RemoteSegment {
  kind: "thinking" | "text" | "tool" | "group" | "note" | "subagent" | "image" | "plan";
  startedMs?: number | null;
  endedMs?: number | null;
  name?: string;
  sticker?: string;
  label?: string;
  status?: string;
  summary?: string;
  text?: string;
  description?: string;
  toolCalls?: number;
  toolsUsed?: string[];
  body?: string;
  items?: RemoteSegment[];
  /** A picture's small copy (image segments; desks from 0.2.130). */
  preview?: string;
}

/** The thinner shape snapshots published before the block upgrade carry. */
export interface RemoteStep {
  kind: "thinking" | "tool" | "group" | "note" | "subagent";
  startedMs?: number | null;
  endedMs?: number | null;
  name?: string;
  status?: string;
  summary?: string;
  text?: string;
  description?: string;
  toolCalls?: number;
  items?: RemoteStep[];
}

export interface RemoteMessage {
  role: string;
  text: string;
  startedMs?: number;
  endedMs?: number;
  compaction?: { summary: string; tokensIn?: number; tokensOut?: number };
  attachments?: RemoteAttachment[];
  segments?: RemoteSegment[];
  steps?: RemoteStep[];
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${rest}s`;
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── small builders ─────────────────────────────────────────────────────────

function span(className: string, text?: string): HTMLElement {
  const node = document.createElement("span");
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Open one image full screen; a tap anywhere closes it. */
function openImage(src: string, alt?: string): void {
  const overlay = document.createElement("div");
  overlay.className = "lightbox";
  const image = document.createElement("img");
  image.src = src;
  if (alt) image.alt = alt;
  overlay.appendChild(image);
  overlay.addEventListener("click", () => overlay.remove());
  document.body.appendChild(overlay);
}

function attachmentRow(attachments: RemoteAttachment[] | undefined): HTMLElement | null {
  if (!attachments || attachments.length === 0) return null;
  const row = document.createElement("div");
  row.className = "chips";
  for (const attachment of attachments) {
    if (attachment.preview) {
      const shot = document.createElement("button");
      shot.className = "attach-thumb";
      shot.title = attachment.name || "Attached image";
      const image = document.createElement("img");
      image.src = attachment.preview;
      image.alt = attachment.name || "Attached image";
      shot.appendChild(image);
      shot.addEventListener("click", () => openImage(attachment.preview!, attachment.name));
      row.appendChild(shot);
      continue;
    }
    const chip = document.createElement("span");
    chip.className = "chip";
    const size = formatSize(attachment.size ?? 0);
    chip.textContent = `${attachment.name || "file"}${size ? ` - ${size}` : ""}`;
    row.appendChild(chip);
  }
  return row;
}

// ── the work blocks ────────────────────────────────────────────────────────

/** The desk's MINT_SETTLE_MIN_MS: a step shorter than this just goes still. */
const SETTLE_MIN_MS = 1500;

function ranLongEnough(startedMs?: number | null, endedMs?: number | null): boolean {
  return (
    typeof startedMs === "number" &&
    typeof endedMs === "number" &&
    endedMs - startedMs >= SETTLE_MIN_MS
  );
}

// The phone redraws the whole transcript on every snapshot - every second or
// so while a run streams. Left alone, each redraw would roll every sticker a
// new random shape, pop the working ones in again and replay every finished
// check, so the transcript flickered. Each step is known by a key that stays
// put across redraws (its place in the conversation), and these remember what
// the phone already showed for it.

/** The desk's check: it lands, holds and fades within this (max-check). */
const SETTLE_SHOW_MS = 1200;
/** The pop a sticker plays when it first arrives (sticker-pop). */
const POP_MS = 500;

/** When each sticker was first drawn, so a redraw does not pop it again. */
const firstDrawn = new Map<string, number>();
/** Steps this phone watched running: only those earn a check when they end. */
const watchedRunning = new Set<string>();
/** When each watched step was seen ending, so its check plays once, through redraws. */
const settledAt = new Map<string, number>();

/**
 * The desk's sticker for one step - the same framed icon, from the same sheet
 * (src/components/stickers.ts) - popping in only the first time it is drawn.
 */
function stepSticker(name: string, key: string): HTMLSpanElement {
  const element = sticker(name);
  const now = performance.now();
  const drawn = firstDrawn.get(key);
  if (drawn === undefined) firstDrawn.set(key, now);
  else if (now - drawn >= POP_MS) element.style.setProperty("--pop-ms", "0ms");
  return element;
}

/**
 * Close a finished step's mark with a check - once, when the phone saw it end,
 * the way the desk does. A chat opened after the fact shows no parade of
 * checks, a failed step never gets one, and a redraw mid-check carries on
 * where it was instead of starting over.
 */
function markSettle(node: HTMLElement, key: string, running: boolean, earned: boolean): void {
  if (running) {
    watchedRunning.add(key);
    return;
  }
  const now = performance.now();
  let at = settledAt.get(key);
  if (at === undefined) {
    if (!earned || !watchedRunning.has(key)) return;
    at = now;
    settledAt.set(key, at);
    watchedRunning.delete(key);
  }
  const elapsed = now - at;
  if (elapsed >= SETTLE_SHOW_MS) return;
  node.dataset["settle"] = "1";
  node.style.setProperty("--settle-delay", `${-Math.round(elapsed)}ms`);
}

function thinkingBlock(segment: RemoteSegment): HTMLElement {
  const running = typeof segment.endedMs !== "number";
  const block = document.createElement("details");
  block.className = `thinking-block${running ? " live" : ""}`;
  const summary = document.createElement("summary");
  // A thought stays private: a plain line that never opens, even from a
  // snapshot published before the desktop stopped sending its words.
  summary.addEventListener("click", (event) => event.preventDefault());
  const label = span("think-label");
  if (running) {
    label.textContent = "Thinking";
    summary.appendChild(label);
  } else {
    const text =
      typeof segment.startedMs === "number" && typeof segment.endedMs === "number"
        ? `Thought for ${formatDuration(segment.endedMs - segment.startedMs)}`
        : "Thought";
    label.textContent = text;
    summary.appendChild(label);
  }
  block.appendChild(summary);
  return block;
}

function toolCard(segment: RemoteSegment, key: string): HTMLElement {
  const status = segment.status === "running" ? "running" : segment.status === "error" ? "error" : "ok";
  const card = document.createElement("details");
  card.className = `tool-card status-${status}`;
  const summary = document.createElement("summary");
  const head = document.createElement("span");
  head.className = "tool-head";
  // The desk's own sticker for the tool, from the same sheet and the same
  // table (src/components/stickers.ts) - never a second icon language.
  head.appendChild(stepSticker(segment.sticker || toolSticker(segment.name ?? "", segment.label ? { description: segment.label } : undefined), key));
  head.appendChild(span("tool-label", segment.label || segment.name || "Worked"));
  // A step that actually took a while closes its mark with a check, exactly
  // as the desk does; the look decides whether the check reads mint or gold.
  markSettle(
    card,
    key,
    status === "running",
    status === "ok" && ranLongEnough(segment.startedMs, segment.endedMs)
  );
  summary.appendChild(head);
  const statusEl = span("tool-status");
  // A finished step needs no word; only a failure gets one.
  if (status === "error") statusEl.textContent = "Failed";
  summary.appendChild(statusEl);
  card.appendChild(summary);
  if (segment.body) {
    const body = document.createElement("pre");
    body.className = "tool-body";
    body.textContent = segment.body;
    card.appendChild(body);
  }
  return card;
}

function groupBlock(segment: RemoteSegment, key: string): HTMLElement {
  const items = segment.items ?? [];
  const running = items.some((item) => item.status === "running");
  const group = document.createElement("details");
  group.className = `tool-group status-${running ? "running" : "ok"}`;
  const summary = document.createElement("summary");
  summary.appendChild(span("think-chevron", "›"));
  // The group wears the working tool's sticker, or the first one's once it
  // settles - the same rule the desk applies to a folded run of calls.
  const shown = items.find((item) => item.status === "running") ?? items[0];
  summary.appendChild(stepSticker(shown?.sticker || toolSticker(shown?.name ?? "helper", shown?.label ? { description: shown.label } : undefined), key));
  summary.appendChild(span("tool-group-label", segment.label || "Working"));
  markSettle(
    group,
    key,
    running,
    items.some((item) => item.status !== "error" && ranLongEnough(item.startedMs, item.endedMs))
  );
  group.appendChild(summary);
  const body = document.createElement("div");
  body.className = "tool-group-body";
  items.forEach((item, index) => body.appendChild(toolCard(item, `${key}.${index}`)));
  group.appendChild(body);
  return group;
}

function noteBlock(segment: RemoteSegment): HTMLElement {
  const note = document.createElement("div");
  note.className = "note-text";
  note.textContent = segment.text ?? "";
  return note;
}

function subagentBlock(segment: RemoteSegment, key: string): HTMLElement {
  const running = segment.status === "running";
  const block = document.createElement("details");
  block.className = `subagent-block status-${running ? "running" : "ok"}`;
  const summary = document.createElement("summary");
  // A helper wears the desk's robot sticker, and its mark settles the same way.
  summary.appendChild(stepSticker(toolSticker("helper"), key));
  markSettle(
    block,
    key,
    running,
    segment.status !== "error" && ranLongEnough(segment.startedMs, segment.endedMs)
  );
  summary.appendChild(span("subagent-name", segment.name || "Helper"));
  block.appendChild(summary);
  const meta = span("subagent-meta");
  const calls = segment.toolCalls ? `${segment.toolCalls} tool calls` : "";
  const tools = (segment.toolsUsed ?? []).slice(0, 4).join(", ");
  meta.textContent = [calls, tools].filter(Boolean).join(" · ");
  if (meta.textContent) block.appendChild(meta);
  const body = document.createElement("div");
  body.className = "subagent-body";
  if (segment.description) body.appendChild(span("subagent-desc", segment.description));
  if (segment.summary) body.appendChild(span("subagent-summary", segment.summary));
  if (body.childElementCount > 0) block.appendChild(body);
  return block;
}

function imageBlock(segment: RemoteSegment): HTMLElement {
  if (segment.preview) {
    const shot = document.createElement("button");
    shot.className = "attach-thumb image-shot";
    shot.title = segment.name || "Picture";
    const image = document.createElement("img");
    image.src = segment.preview;
    image.alt = segment.name || "Picture";
    shot.appendChild(image);
    shot.addEventListener("click", () => openImage(segment.preview!, segment.name));
    return shot;
  }
  const note = document.createElement("div");
  note.className = "note-text";
  note.appendChild(icon("eye", 13));
  note.appendChild(
    span("", segment.name ? `Screenshot on the computer - ${segment.name}` : "Screenshot on the computer")
  );
  return note;
}

function textBlock(text: string, key?: string, live = false, fresh = false): HTMLElement {
  const block = document.createElement("div");
  block.className = "md";
  block.innerHTML = renderMarkdown(text);
  drawDiagrams(block);
  if (key) revealWords(block, key, live, fresh);
  return block;
}

// ── a reply's words come in one by one ─────────────────────────────────────
//
// The phone gets a reply in snapshots about a second apart and draws the whole
// chat again each time. So each reply part remembers when each of its words
// was due: words new in this snapshot flow in, left to right, over the time
// they took to arrive - the model's own speed - and a word still fading in
// when the next snapshot lands carries on where it was instead of starting over. A chat opened after the fact - or a
// long reply joined part way - shows what is already there at once.

/** How long one word takes to fade in. Keep in step with word-in in styles.css. */
const WORD_IN_MS = 180;
/** The gap assumed before a reply's second snapshot shows how fast it comes. */
const FIRST_SPREAD_MS = 500;
/** Words show this much faster than the model writes, so they stay close behind. */
const PACE_AHEAD = 1.15;
/** Never let the words fall further behind the reply than this. */
const MAX_LAG_MS = 2000;
/** The slowest a word may come in, however slow the model. */
const MAX_STEP_MS = 70;
/** Once the reply is done, whatever is still to come shows within this long. */
const DONE_SPREAD_MS = 500;
/** A live reply first seen with more words than this shows them at once. */
const JOIN_SHOWN = 60;
/** A reply that started and finished between two snapshots flows in within
 *  this long - a short Chat or Bridge answer often does - at most this fast a word. */
const FRESH_SPREAD_MS = 1200;
const FRESH_STEP_MS = 35;

interface WordBatch {
  from: number;
  start: number;
  step: number;
}

interface WordState {
  count: number;
  /** When this part first grew, and how many words it had then: its average speed. */
  firstAt: number;
  firstCount: number;
  done?: boolean;
  batches: WordBatch[];
}

const wordState = new Map<string, WordState>();

function wordDue(state: { batches: WordBatch[] }, index: number): number {
  for (let i = state.batches.length - 1; i >= 0; i--) {
    const batch = state.batches[i]!;
    if (index >= batch.from) return batch.start + (index - batch.from) * batch.step;
  }
  return 0;
}

function revealWords(block: HTMLElement, key: string, live: boolean, fresh = false): void {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
    // Code blocks show whole: a half-drawn command reads wrong. Diagram labels
    // are SVG text, where an HTML span is not drawn.
    acceptNode: (node) =>
      node.parentElement?.closest("pre, svg") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  const pieces = nodes.map((node) => (node.textContent ?? "").split(/(\s+)/));
  const total = pieces.reduce((sum, parts) => sum + parts.filter((part) => part.trim()).length, 0);
  const now = performance.now();
  let state = wordState.get(key);
  // A finished part seen for the first time shows whole and needs no record:
  // keeping one for every old reply would push the live one out. A fresh one
  // (it came and finished between two snapshots) flows in quickly instead.
  if (!state && !live && !fresh) return;
  if (!state && fresh) {
    state = {
      count: total,
      firstAt: now,
      firstCount: 0,
      done: true,
      batches: [{ from: 0, start: now, step: Math.max(2, Math.min(FRESH_STEP_MS, FRESH_SPREAD_MS / Math.max(1, total))) }]
    };
    wordState.set(key, state);
    if (wordState.size > 200) wordState.delete(wordState.keys().next().value!);
  }
  if (state) {
    // Most recently used last, so the live reply is never the one dropped.
    wordState.delete(key);
    wordState.set(key, state);
  }
  // Text that was rewritten shorter starts its count again from there.
  if (state && total < state.count) state.count = total;
  if (!state) {
    const shown = live && total <= JOIN_SHOWN ? 0 : total;
    state = { count: shown, firstAt: 0, firstCount: shown, batches: [] };
    wordState.set(key, state);
    if (wordState.size > 200) wordState.delete(wordState.keys().next().value!);
  }
  if (total > state.count) {
    // Words show at the model's own average speed (words so far over time so
    // far), a little quicker, so they flow evenly however unevenly the
    // snapshots land - no stop-and-go at each one.
    if (!state.firstAt) {
      // Count from this snapshot on: how long its own words took is unknown.
      state.firstAt = now;
      state.firstCount = total;
    }
    const elapsed = now - state.firstAt;
    const perWord = elapsed > 300 ? elapsed / (total - state.firstCount) : FIRST_SPREAD_MS / (total - state.count);
    // Words from the last snapshot not yet begun are planned again with the new
    // ones, in order; a pile-up past MAX_LAG_MS is caught up quicker.
    let from = state.count;
    while (from > 0 && state.batches.length && wordDue(state, from - 1) > now) from--;
    const step = Math.max(2, Math.min(MAX_STEP_MS, perWord / PACE_AHEAD, MAX_LAG_MS / (total - from)));
    state.batches.push({ from, start: now, step });
    if (state.batches.length > 4) state.batches.shift();
    state.count = total;
  }
  if (!live && !state.done && state.batches.length) {
    // The reply is done: the words still to come keep flowing, quicker, to the end.
    state.done = true;
    let from = total;
    while (from > 0 && wordDue(state, from - 1) > now) from--;
    if (from < total) {
      const last = state.batches[state.batches.length - 1]!;
      state.batches.push({ from, start: now, step: Math.min(last.step, DONE_SPREAD_MS / (total - from)) });
    }
  }
  let index = 0;
  nodes.forEach((node, n) => {
    const parts = pieces[n]!;
    let fading = false;
    const ages = parts.map((part) => {
      if (!part.trim()) return null;
      const age = now - wordDue(state!, index++);
      if (age < WORD_IN_MS) fading = true;
      return age;
    });
    if (!fading) return;
    const out = document.createDocumentFragment();
    parts.forEach((part, i) => {
      const age = ages[i];
      if (age === null || age === undefined || age >= WORD_IN_MS) {
        out.appendChild(document.createTextNode(part));
        return;
      }
      const word = document.createElement("span");
      word.className = "word-in";
      word.style.animationDelay = `${Math.round(-age)}ms`;
      word.textContent = part;
      out.appendChild(word);
    });
    node.replaceWith(out);
  });
}

/** The run's checklist, drawn like the desk's Plan card. */
function planBlock(segment: RemoteSegment, live: boolean): HTMLElement {
  // The desk's own plan card, drawn by the same code (chat-plan.ts).
  const items = ((segment.items ?? []) as Array<{ text?: string; status?: string }>).map(
    (item) => ({ text: item.text ?? "", status: (item.status ?? "pending") as PlanItem["status"] })
  );
  const card = document.createElement("div");
  card.className = "plan-block";
  paintPlan(card, items, live);
  return card;
}

function segmentNode(segment: RemoteSegment, key: string): HTMLElement | null {
  switch (segment.kind) {
    case "plan":
      // Only a live reply draws its plan among the steps.
      return planBlock(segment, true);
    case "thinking":
      return thinkingBlock(segment);
    case "tool":
      return toolCard(segment, key);
    case "group":
      return groupBlock(segment, key);
    case "note":
      return noteBlock(segment);
    case "subagent":
      return subagentBlock(segment, key);
    case "image":
      return imageBlock(segment);
    case "text":
      // Only a live reply draws its text among the steps.
      return textBlock(segment.text ?? "", key, true);
    default:
      return null;
  }
}

/** Older snapshots kept a thinner step list; this lifts it to the new shape. */
function legacySegments(steps: RemoteStep[] | undefined): RemoteSegment[] {
  const lift = (step: RemoteStep): RemoteSegment => {
    switch (step.kind) {
      case "thinking":
        return { kind: "thinking", startedMs: step.startedMs, endedMs: step.endedMs };
      case "tool":
        return {
          kind: "tool",
          name: step.name,
          label: step.summary || step.name || "Worked",
          status: step.status
        };
      case "group":
        return { kind: "group", status: step.status, items: (step.items ?? []).map(lift) };
      case "note":
        return { kind: "note", text: step.text };
      default:
        return {
          kind: "subagent",
          name: step.name,
          description: step.description,
          summary: step.summary,
          status: step.status,
          toolCalls: step.toolCalls
        };
    }
  };
  return (steps ?? []).map(lift);
}

// ── messages ───────────────────────────────────────────────────────────────

function messageNode(message: RemoteMessage, index: number, freshReply?: number): HTMLElement {
  if (message.role === "user") {
    const node = document.createElement("div");
    node.className = "msg user";
    if (message.text) {
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      bubble.textContent = message.text;
      node.appendChild(bubble);
    }
    const chips = attachmentRow(message.attachments);
    if (chips) node.appendChild(chips);
    return node;
  }

  const node = document.createElement("div");
  node.className = "msg assistant";

  if (message.compaction) {
    const card = document.createElement("details");
    card.className = "compact-card";
    const summary = document.createElement("summary");
    summary.textContent = "Compacted older history";
    const body = document.createElement("div");
    body.className = "compact-body";
    body.textContent = message.compaction.summary ?? "";
    card.appendChild(summary);
    card.appendChild(body);
    node.appendChild(card);
  }

  const segments =
    message.segments && message.segments.length > 0
      ? message.segments
      : legacySegments(message.steps);
  const textParts = segments.filter((segment) => segment.kind === "text" && segment.text);
  // The plan stays in view after the run, like the desk's card.
  const work = segments.filter((segment) => segment.kind !== "text" && segment.kind !== "plan");
  const plans = segments.filter((segment) => segment.kind === "plan");
  const live = typeof message.endedMs !== "number";
  const fresh = !live && typeof message.startedMs === "number" && message.startedMs === freshReply;
  // A step's key is its place in the conversation - the reply (by when it
  // started, which survives older history being compacted away) and the
  // step's position in it - so it stays the same on every redraw.
  const replyKey = typeof message.startedMs === "number" ? `r${message.startedMs}` : `m${index}`;
  const stepKey = (segment: RemoteSegment) => `${replyKey}.${segments.indexOf(segment)}`;

  if (live) {
    // While the run is going, the blocks appear in order - the same thing the
    // desk shows - so the phone never has to open anything to follow along.
    for (const segment of segments) {
      const block = segmentNode(segment, stepKey(segment));
      if (block) node.appendChild(block);
    }
  } else if (work.length > 0) {
    const fold = document.createElement("details");
    fold.className = "run-thought";
    const summary = document.createElement("summary");
    summary.appendChild(span("think-chevron", "›"));
    const label = span("fold-label");
    if (typeof message.startedMs === "number") label.dataset.started = String(message.startedMs);
    if (typeof message.endedMs === "number") label.dataset.ended = String(message.endedMs);
    const thought = work.some((segment) => segment.kind === "thinking");
    label.dataset.thinking = thought ? "1" : "";
    label.textContent = foldText(message.startedMs, message.endedMs, thought);
    summary.appendChild(label);
    fold.appendChild(summary);
    const body = document.createElement("div");
    body.className = "run-thought-body";
    for (const segment of work) {
      const block = segmentNode(segment, stepKey(segment));
      if (block) body.appendChild(block);
    }
    fold.appendChild(body);
    node.appendChild(fold);
  }

  if (!live) for (const plan of plans) node.appendChild(planBlock(plan, false));

  if (live) {
    // Nothing extra: text is already in the ordered blocks above.
  } else if (textParts.length > 0) {
    for (const segment of textParts) node.appendChild(textBlock(segment.text!, stepKey(segment), false, fresh));
  } else if (message.text) {
    node.appendChild(textBlock(message.text, `${replyKey}.t`, false, fresh));
  }

  const chips = attachmentRow(message.attachments);
  if (chips) node.appendChild(chips);
  return node;
}

/** The fold row's words; a live run keeps counting until the answer ends. */
export function foldText(
  startedMs: number | undefined,
  endedMs: number | undefined,
  thinking: boolean
): string {
  const verb = thinking ? "Thought" : "Worked";
  if (typeof startedMs !== "number") return `${verb}`;
  const end = typeof endedMs === "number" ? endedMs : Date.now();
  return `${verb} for ${formatDuration(Math.max(0, end - startedMs))}`;
}

/**
 * Which of the desk's two tool-work skins this transcript wears. A house name
 * credited to OpenAI reads mint; every other name reads paper and silver; a
 * run at Max or Ultra adds the gold settle mark on top. Chosen from the chat's
 * model, so a re-pick re-skins the whole transcript exactly as the desk does.
 */
export interface TranscriptLook {
  look: "mint" | "paper";
  max: boolean;
}

/** Redraw a whole transcript into a container. */
export function renderMessages(
  container: HTMLElement,
  messages: RemoteMessage[],
  look: TranscriptLook = { look: "paper", max: false },
  /** The start of a reply that arrived already finished while this chat was open. */
  freshReply?: number
): void {
  container.dataset.runLook = look.look;
  container.dataset.runMax = look.max ? "1" : "0";
  // Every looping motion (wobble, shine, orbit, blade) starts at the same
  // shared moment, so a redraw picks each one up mid-swing instead of
  // restarting it - the animations read as one continuous movement.
  container.style.setProperty("--run-phase", `${-Math.round(performance.now())}ms`);
  container.textContent = "";
  messages.forEach((message, index) => container.appendChild(messageNode(message, index, freshReply)));
  tickLabels(container);
}

/** Keep open fold rows counting while their answer streams. */
export function tickLabels(root: ParentNode): void {
  const labels = root.querySelectorAll<HTMLElement>(".fold-label[data-started]");
  for (const label of labels) {
    if (label.dataset.ended) continue;
    const started = Number(label.dataset.started);
    if (!Number.isFinite(started)) continue;
    label.textContent = foldText(started, undefined, label.dataset.thinking === "1");
  }
}
