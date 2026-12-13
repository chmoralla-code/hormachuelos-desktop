/**
 * Parallel agents, for Gemini 4 Argon only.
 *
 * Argon thinks for a while before its first word, and a reply that sits still
 * for seconds reads as a frozen app. While the app's own working row is on
 * screen, the reply grows a small panel of agents working in parallel - each
 * naming one angle of the user's own goal - and one more joins every
 * `AGENTS_STEP_MS`, up to a random handful.
 *
 * It is presentation, and only that: no extra model call is made, no subagent
 * runs, and a row never reports a result. Every line is present tense and
 * unfinished ("Reading how X works today"), the lines trade places every few
 * seconds so a long wait never looks parked, and each row counts its own
 * seconds. The panel is a `<details>`: the reader can fold it at any moment,
 * and the chat folds it when the working row goes.
 */

import { icon } from "./icons";
import { providerMark } from "./provider-logos";

/** The one model this rides on. */
export const ARGON_MODEL = "gemini-4-argon-house";

/** Silence before the panel appears: a quick answer never shows one. */
export const AGENTS_FIRST_AT_MS = 7_000;

/** How often one more agent joins, while the wait goes on. */
export const AGENTS_STEP_MS = 6_000;

/** How long a line stands before it trades places with the next angle. */
export const AGENTS_SWAP_MS = 9_000;

/** The most agents a run ever shows. */
export const AGENTS_MAX = 5;

/** The fewest. */
const AGENTS_MIN = 2;

/** "12s", "1m 04s": the app's own shape, small enough for a row. */
function shortDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/**
 * How many agents this run shows: 2 to 5, drawn once from the run's own seed so
 * the number never changes under the reader's eyes.
 */
export function agentCount(seed: number): number {
  const mixed = Math.abs(Math.imul(seed ^ 0x9e3779b9, 2654435761)) % (AGENTS_MAX - AGENTS_MIN + 1);
  return AGENTS_MIN + mixed;
}

/**
 * Openers a goal reads better without: the panel names the work, not the order
 * that asked for it. Longest first, so "make me" wins over "make".
 */
const LEADING_OPENERS: string[] = [
  "i want you to",
  "i need you to",
  "can you please",
  "could you please",
  "please can you",
  "please",
  "can you",
  "could you",
  "would you",
  "help me",
  "make me",
  "give me",
  "show me",
  "i want",
  "i need",
  "let's",
  "lets",
  "make",
  "create",
  "build",
  "write",
  "generate",
  "design",
  "draw",
  "code",
  "add",
  "fix",
  "update",
  "change"
];

/**
 * The user's goal in a few words, for the agents to name.
 *
 * Fenced blocks, code spans and links are dropped: they are never the point of
 * the sentence and they read badly inside a line of prose. A quoted phrase wins
 * over the sentence around it ("create fresh \"a pelican riding a bicycle\""
 * names the pelican, not the order), a leading opener is dropped, and only the
 * first clause is kept. Nothing is cut mid-word and nothing is left with a
 * trailing ellipsis - a line too long for the row fades at its tail instead
 * (see `.agent-line` in the stylesheet).
 */
export function goalPhrase(text: string): string {
  const flat = (text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return "your request";
  // The quoted part of a sentence is usually the thing being asked for.
  const quoted = flat.match(/["\u201c\u2018']([^"\u201c\u201d\u2018\u2019']{8,90})["\u201d\u2019']/);
  let phrase = (quoted?.[1] ?? flat).replace(/^[\s"'\u201c\u201d([{]+/, "").replace(/[\s"'\u201c\u201d)\]}]+$/, "");
  // Drop the order, keep the subject: "create a lava lamp" -> "a lava lamp".
  // Twice, because openers stack ("please can you build ...").
  for (let pass = 0; pass < 2; pass += 1) {
    const lower = phrase.toLowerCase();
    const opener = LEADING_OPENERS.find((candidate) => lower.startsWith(`${candidate} `));
    if (!opener) break;
    phrase = phrase.slice(opener.length + 1).trim();
  }
  // First clause only: a goal is one thought, not the whole message. A mark
  // ends the clause only when a space or the text follows it - "three.js" and
  // "v1.2" are one word, not two sentences.
  const clause = phrase.split(/[.!?;](?=\s|$)|\n|,\s/)[0].replace(/["\u201c\u201d]/g, "").trim();
  const words = clause.split(" ").filter(Boolean).slice(0, 14).join(" ");
  const capped = words.length > 96 ? words.slice(0, 96).replace(/\s+\S*$/, "") : words;
  return capped.replace(/[\s"'([{.,;:!?-]+$/, "") || "your request";
}

/**
 * One angle of the work per agent: deliberately present tense and deliberately
 * unfinished. The panel shows what is being worked through, never a result.
 * There are more angles than agents, so every row has somewhere to move to.
 */
const ANGLES: string[] = [
  "Mapping the files {goal} touches",
  "Reading how {goal} works today",
  "Sketching the smallest change for {goal}",
  "Checking the project's own style around {goal}",
  "Looking for what {goal} could break",
  "Comparing two ways to do {goal}",
  "Collecting the exact names and paths for {goal}",
  "Walking the edge cases of {goal}",
  "Following the data through {goal}",
  "Rereading the parts of {goal} that matter most",
  "Weighing the simplest version of {goal}",
  "Checking what {goal} leans on",
  "Tidying the plan for {goal}",
  "Looking twice at the risky part of {goal}"
];

/**
 * The same angles for a build-from-scratch goal: a lava lamp or a voxel island
 * has no files to map and no project style to match, so the talk is about the
 * scene being invented - still present tense, still never a result.
 */
const BUILD_ANGLES: string[] = [
  "Choosing the palette and light for {goal}",
  "Blocking out the scene for {goal}",
  "Sketching the subject of {goal}",
  "Planning the materials and maps for {goal}",
  "Laying out the build order for {goal}",
  "Weighing the physics in {goal}",
  "Plotting the camera and framing for {goal}",
  "Dressing the backdrop of {goal}",
  "Thinking through the motion in {goal}",
  "Setting the realism bar for {goal}",
  "Listing the details that sell {goal}",
  "Comparing two ways to build {goal}",
  "Sizing up {goal} against the photo bar",
  "Preparing the look pass for {goal}"
];

/**
 * Whether the user's ask is a build-from-scratch one - the panel then talks
 * about inventing a scene rather than editing a codebase. Judged on the raw
 * message: `goalPhrase` has already dropped the verb by the time it returns.
 */
export function creativeAsk(text: string): boolean {
  return /\b(make|creat|build|built|design|draw|paint|sculpt|model|render|animat|generat|craft|forge)\w*/i.test(
    text ?? ""
  );
}

interface AgentRow {
  root: HTMLElement;
  line: HTMLElement;
  time: HTMLElement;
  /** When this agent joined: its own counter starts here. */
  startedAt: number;
  /** Where it is in the shuffled angle order. */
  slot: number;
  nextSwapAt: number;
}

export interface AgentsPanel {
  el: HTMLDetailsElement;
  /** Add the next agent; false once the panel shows them all or has finished. */
  addRow(): boolean;
  /** Count every agent's seconds, and move a line that has stood long enough. */
  tick(now: number): void;
  /** Finish and fold the panel once work or narration moves past it. */
  fold(): void;
  /** True once the panel has folded and stopped counting. */
  readonly done: boolean;
  /** How many agents are showing. */
  readonly shown: number;
}

/**
 * Build the panel: a foldable list of agents, open, already showing its first.
 */
export function buildAgentsPanel(goal: string, total: number, seed: number, creative = false): AgentsPanel {
  const el = document.createElement("details");
  el.className = "agents-block";
  el.open = true;

  const summary = document.createElement("summary");
  summary.className = "agents-summary";
  const title = document.createElement("span");
  title.className = "agents-title";
  const chevron = icon("chevron", 12);
  chevron.classList.add("agents-chevron");
  summary.append(title, chevron);

  const body = document.createElement("div");
  body.className = "agents-body";
  el.append(summary, body);

  const pool = creative ? BUILD_ANGLES : ANGLES;

  const order = pool.map((_, index) => index);
  let state = (seed || 1) >>> 0;
  for (let i = order.length - 1; i > 0; i -= 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    const j = state % (i + 1);
    const swap = order[i];
    order[i] = order[j];
    order[j] = swap;
  }

  const rows: AgentRow[] = [];
  const openedAt = Date.now();
  let finished = false;
  const textFor = (angle: number) => pool[angle].replace("{goal}", goal);
  const spoken = () => new Set(rows.map((row) => row.line.textContent ?? ""));

  const paintTitle = (now: number) => {
    const count = rows.length;
    title.textContent = finished
      ? `${count === 1 ? "1 agent" : `${count} agents`} · ${shortDuration(now - openedAt)}`
      : `${count === 1 ? "1 agent" : `${count} agents`} working · ${shortDuration(now - openedAt)}`;
  };

  const addRow = () => {
    if (finished || rows.length >= total) return false;
    // The next unused angle, not just the next slot: a row that already
    // rotated may be holding the line this agent would otherwise repeat.
    const used = spoken();
    let slot = rows.length % order.length;
    for (let step = 0; step < order.length; step += 1) {
      const candidate = (rows.length + step) % order.length;
      if (!used.has(textFor(order[candidate]))) {
        slot = candidate;
        break;
      }
    }
    const root = document.createElement("div");
    root.className = "agent-row";
    // Each agent wears its maker's mark, lit: this name is Google's, so the
    // rows carry Google's G with a slow glow rather than a plain dot. The glow
    // is staggered per row so the panel breathes instead of blinking together.
    const mark = document.createElement("span");
    mark.className = "agent-mark";
    mark.innerHTML = providerMark("Google");
    if (!mark.innerHTML) mark.className = "agent-dot";
    mark.style.animationDelay = `${(rows.length * 180) % 900}ms`;
    const line = document.createElement("span");
    line.className = "agent-line";
    line.textContent = textFor(order[slot]);
    const time = document.createElement("span");
    time.className = "agent-time";
    time.textContent = "0s";
    root.append(mark, line, time);
    body.appendChild(root);
    const now = Date.now();
    rows.push({
      root,
      line,
      time,
      startedAt: now,
      slot,
      // Staggered so the rows never trade places in unison.
      nextSwapAt: now + AGENTS_SWAP_MS + ((now + rows.length * 977) % 2_600)
    });
    paintTitle(now);
    return true;
  };

  const tick = (now: number) => {
    if (finished) return;
    for (const row of rows) {
      const elapsed = shortDuration(now - row.startedAt);
      if (row.time.textContent !== elapsed) row.time.textContent = elapsed;
      if (now < row.nextSwapAt) continue;
      // The next angle no other agent is already saying, so the list never
      // repeats itself on screen.
      const used = spoken();
      let slot = row.slot;
      for (let step = 1; step <= order.length; step += 1) {
        const candidate = (row.slot + step) % order.length;
        if (!used.has(textFor(order[candidate]))) {
          slot = candidate;
          break;
        }
      }
      row.slot = slot;
      row.line.classList.remove("swap");
      void row.line.offsetWidth;
      row.line.textContent = textFor(order[slot]);
      row.line.classList.add("swap");
      row.nextSwapAt = now + AGENTS_SWAP_MS + ((now + slot * 613) % 2_600);
    }
    paintTitle(now);
  };

  addRow();

  return {
    el,
    addRow,
    tick,
    fold: () => {
      if (finished) return;
      finished = true;
      const now = Date.now();
      for (const row of rows) {
        row.time.textContent = shortDuration(now - row.startedAt);
      }
      paintTitle(now);
      el.open = false;
      el.classList.add("settled");
    },
    get done() {
      return finished;
    },
    get shown() {
      return rows.length;
    }
  };
}
