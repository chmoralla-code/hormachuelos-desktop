/**
 * Max effort's motion: a house model at its top effort works longer and
 * harder, so its trail shows it - rows land instead of appearing, finished
 * steps settle with a check, and step narration types in.
 *
 * Every effect here is a one-shot marked on an attribute (never a class: the
 * row's className is rewritten on every status change and would cut an effect
 * short), removed again when it ends. The looks live in app.css under the
 * reply's `[data-run-max]` stamp; only transform and opacity move, so a slow PC keeps up,
 * and "reduce motion" switches all of it off. `settleRow` is shared with the
 * OpenAI house look, which closes a finished step's ring in mint where Max
 * settles it in gold - the same one-shot, two skins, decided by the stylesheet.
 */

/** How long one block of step narration takes to type in. Keep in step with max-type in app.css. */
export const MAX_TYPE_MS = 520;

/** Rows landing closer together than this are one burst, and are dealt in turn. */
const BURST_MS = 220;
/** The gap between two rows of one burst. */
const DEAL_MS = 60;
/** A burst never waits longer than this, however many rows it holds. */
const DEAL_CAP_MS = 240;

let lastLandMs = 0;
let dealt = 0;

/** Mark `el` for a one-shot, until `last` - its longest animation - ends. */
function once(el: HTMLElement, attribute: string, last: string) {
  const name = `data-${attribute}`;
  el.setAttribute(name, "");
  const clear = (event: AnimationEvent) => {
    // The row's working loops bubble here too; only the one-shot's last part ends it.
    if (event.animationName !== last) return;
    el.removeAttribute(name);
    el.removeEventListener("animationend", clear);
  };
  el.addEventListener("animationend", clear);
  // A backstop, so a row whose animation never runs (hidden, reduced motion)
  // never keeps the mark.
  window.setTimeout(() => el.removeAttribute(name), 2000);
}

/** A new row lands: rises into place, the rows of one burst dealt in turn. */
export function landRow(el: HTMLElement) {
  const now = performance.now();
  dealt = now - lastLandMs < BURST_MS ? dealt + 1 : 0;
  lastLandMs = now;
  el.style.setProperty("--max-deal", `${Math.min(dealt * DEAL_MS, DEAL_CAP_MS)}ms`);
  once(el, "max-land", "max-land");
}

/**
 * A step that just finished: its sticker settles with a check. The caller
 * decides which rows are old enough to deserve one; this only marks the row.
 */
export function settleRow(el: HTMLElement) {
  once(el, "settle", "max-check");
}

export function shineRow(el: HTMLElement) {
  once(el, "shine", "silver-pass");
}

/**
 * Type in a streaming reply's blocks. The reply is repainted from markdown many
 * times a second, so every block is new on each paint: `starts` remembers when
 * each block position first appeared, and a negative delay carries the reveal
 * on from where it was instead of restarting it.
 */
export function typeIn(container: HTMLElement, starts: number[]) {
  const now = performance.now();
  Array.from(container.children).forEach((child, index) => {
    if (starts[index] === undefined) starts[index] = now;
    const age = now - starts[index]!;
    if (age >= MAX_TYPE_MS) return;
    child.classList.add("max-type");
    if (age > 0) (child as HTMLElement).style.animationDelay = `-${Math.round(age)}ms`;
  });
}

/** The words a long Max thought rotates through, about ten seconds each. */
const DEEP_WORDS = [
  "Going deeper",
  "Working through it",
  "Weighing the options",
  "Lining it up",
  "Pulling it together",
  "Testing the approach",
  "Working the problem",
  "Giving it another pass",
];

/**
 * The live thought's words at Max: they move on as the thought runs long, so a
 * long think reads as depth, never as a stuck app. Past 45s the words keep
 * rotating - a phrase that sits unchanged is exactly the frozen look this
 * exists to avoid, so the list never runs out.
 */
export function deepThinkingWord(seconds: number): string {
  if (seconds < 15) return "Thinking deeply";
  if (seconds < 45) return "Checking every angle";
  return DEEP_WORDS[Math.floor((seconds - 45) / 10) % DEEP_WORDS.length];
}

/** A FABLE row lands: it fades up into place, once. */
export function starLand(el: HTMLElement) {
  once(el, "star-land", "star-rise");
}

/** The words a long FABLE thought rotates through, about ten seconds each. */
const STAR_WORDS = [
  "Charting deeper",
  "Tracing the route",
  "Following the thread",
  "Reading the map",
  "Plotting the path",
  "Finding the way",
  "Aligning the stars",
  "Sighting the landing",
];

/**
 * FABLE's live thought words: they move on as the thought runs long, the same
 * way Max's do, in the Constellation look's own words.
 */
export function starThinkingWord(seconds: number): string {
  if (seconds < 15) return "Mapping it out";
  if (seconds < 45) return "Connecting the dots";
  return STAR_WORDS[Math.floor((seconds - 45) / 10) % STAR_WORDS.length];
}

/**
 * The line under a locked thought row, for every model in every mode. It never
 * quotes the thought: it only says the model was thinking, in words that move
 * on from row to row so a long run does not read the same line ten times.
 * None repeats a live word above (DEEP_WORDS, STAR_WORDS), which can show at
 * the same time.
 */
const THOUGHT_LINES = [
  "Analyzing deeper",
  "Thinking it through",
  "Finding a way forward",
  "Piecing it together",
  "Looking at every side",
  "Sharpening the plan",
  "Checking the details",
  "Working out the best path",
  "Reading between the lines",
  "Mapping the next move",
  "Untangling the problem",
  "Testing an idea",
  "Double-checking the approach",
  "Sizing up the options",
  "Getting to the bottom of it",
  "Lining up the next step",
];

/** The nth thought line; consecutive n never repeat until the list runs out. */
export function thoughtLine(n: number): string {
  const count = THOUGHT_LINES.length;
  return THOUGHT_LINES[((Math.floor(n) % count) + count) % count];
}

/**
 * FABLE's own mark: five stars joined into a little kite. Drawn inline, so it
 * needs no asset and takes the colour of the text around it. The stylesheet
 * spins it and pulses it big-to-small while FABLE works (app.css,
 * `[data-run-look="star"]`), and holds it still once the work is done.
 */
export function constellationMark(size = 13, className = "star-mark"): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  const stars: Array<[number, number]> = [[8, 1.8], [13.6, 6], [11.4, 13.6], [4.6, 13.6], [2.4, 6]];
  const lines = document.createElementNS(ns, "polyline");
  lines.setAttribute("points", [...stars, stars[0]].map(([x, y]) => `${x},${y}`).join(" "));
  lines.setAttribute("fill", "none");
  lines.setAttribute("stroke", "currentColor");
  lines.setAttribute("stroke-width", "1");
  lines.setAttribute("stroke-linejoin", "round");
  lines.setAttribute("class", "star-lines");
  svg.appendChild(lines);
  for (const [x, y] of stars) {
    const dot = document.createElementNS(ns, "circle");
    dot.setAttribute("cx", String(x));
    dot.setAttribute("cy", String(y));
    dot.setAttribute("r", "1.7");
    dot.setAttribute("fill", "currentColor");
    svg.appendChild(dot);
  }
  const heart = document.createElementNS(ns, "circle");
  heart.setAttribute("cx", "8");
  heart.setAttribute("cy", "8.4");
  heart.setAttribute("r", "1.3");
  heart.setAttribute("fill", "currentColor");
  heart.setAttribute("class", "star-heart");
  svg.appendChild(heart);
  return svg;
}

export interface ChatThinkingContext {
  prompt?: string;
  hasImage?: boolean;
  hasFile?: boolean;
  hasDoc?: boolean;
  research?: boolean;
}

const CHAT_MID_WORDS = [
  "Weighing the details…",
  "Connecting the pieces…",
  "Checking the facts…",
  "Sorting out the nuances…",
  "Structuring a clear answer…",
];

const CHAT_DEEP_WORDS = [
  "Reasoning through the details…",
  "Comparing the angles…",
  "Double-checking the logic…",
  "Organizing the response…",
  "Weighing the best approach…",
  "Verifying key points…",
  "Refining the explanation…",
  "Cross-checking assumptions…",
  "Pulling the threads together…",
  "Sharpening the answer…",
  "Checking for edge cases…",
  "Polishing the final thoughts…",
];

function chatOpeningWord(ctx?: ChatThinkingContext): string {
  if (ctx?.research) return "Scoping the research…";
  if (ctx?.hasDoc) return "Reviewing your document…";
  if (ctx?.hasImage) return "Examining the image…";
  if (ctx?.hasFile) return "Reading your file…";
  const prompt = ctx?.prompt ?? "";
  if (/\b(write|draft|essay|email|letter|story|poem|rewrite|summarize|summary|translate)\b/i.test(prompt)) {
    return "Shaping the draft…";
  }
  if (/\b(solve|calculate|compute|prove|debug|fix|formula|equation|math|code)\b/i.test(prompt)) {
    return "Working through the problem…";
  }
  if (/\b(why|how|what|explain|compare|difference|pros|cons|should)\b|\?/i.test(prompt)) {
    return "Unpacking your question…";
  }
  return "Reading your prompt…";
}

/**
 * Meaningful, context-aware status phrases for Chat mode while a reply is
 * thinking, progressing smoothly from what was asked into deeper reasoning.
 */
export function chatThinkingWord(seconds: number, seed: number, ctx?: ChatThinkingContext): string {
  const s = Number.isFinite(seed) ? Math.abs(Math.floor(seed)) : 0;
  if (seconds < 4) return chatOpeningWord(ctx);
  if (seconds < 10) return CHAT_MID_WORDS[s % CHAT_MID_WORDS.length]!;
  return CHAT_DEEP_WORDS[(s + Math.floor((seconds - 10) / 6)) % CHAT_DEEP_WORDS.length]!;
}
