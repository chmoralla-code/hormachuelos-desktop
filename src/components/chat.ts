import "./prompt-suggest.css";
import "./viewed-images.css";
import "./parallel-agents.css";
import { TokenMeter, type TokenMeterState } from "./token-meter";
import { BrainButton, brainRunEnded, brainTouch, touchedPath } from "./brain";
import { api, FUSION_FULL_MESSAGE, isFreeHaikuStop, LIMIT_STOP_MESSAGE, type AgentEvent, type AgentMode, type AttachmentInfo, type ReconnectCause, type RunProof } from "../ipc";
import { proofBadge } from "./proof-badge";
import { runErrorCard } from "../run-errors";
import { icon } from "./icons";
import { withIdea, type ChatIdea } from "./chat-ideas";
import { foldsIntoRow, formatDuration, helperLines, plannedSections, rowLabel, runHosts, runMark, runSummary, stepLabel as chatStepLabel, stepMark, stepNote, stepRuns, type StepState } from "./chat-tool-row";
import {
  AGENTS_FIRST_AT_MS,
  AGENTS_STEP_MS,
  ARGON_MODEL,
  agentCount,
  buildAgentsPanel,
  creativeAsk,
  goalPhrase,
  type AgentsPanel
} from "./parallel-agents";
import { motionOn } from "./effects";
import { TurnRail, type RailTurn } from "./turn-rail";
import { showImages } from "./chat-images";
import { setCuLook } from "./cu-look";
import { attachImageActions, fileNameFromPath } from "./image-viewer";
import { openImageEditor } from "./image-editor";
import { renderMarkdown } from "./markdown";
import { answerFileName, answerPieces, answerText } from "./chat-export";
import { stripDocTagsForDisplay } from "./doc-editor-logic";
import { redoFrom } from "./redo";
import {
  CITATION_STYLES,
  DEFAULT_LENGTH,
  RESEARCH_LENGTHS,
  loadCitationStyle,
  researchChip,
  saveCitationStyle,
  type CitationStyle,
  type ResearchLength
} from "./research";
import { pictureAsk } from "./picture-ask";
import { drawDiagrams } from "./diagrams";
import { mark, stripEmoji } from "./marks";
import {
  ASTRA_TOP_EFFORT,
  contextWindowTokens,
  DEFAULT_EFFORT,
  findModelOption,
  isAstraFamily,
  HOUSE_PROVIDER,
  isAnthropicModel,
  isFableModel,
  isHouseAlias,
  isOpenAIModel,
  isOwnKeyProvider,
  sellsFusion,
  TERRA_61_MODEL,
  wireEffort
} from "./models";
import {
  chatThinkingWord,
  deepThinkingWord,
  landRow,
  settleRow,
  shineRow,
  starLand,
  starThinkingWord,
  thoughtLine,
  typeIn,
  type ChatThinkingContext
} from "./max-motion";
import { setSticker, sticker, toolSticker } from "./stickers";
import { describeKinds, formatClockTime, workCategory, WORK_LABELS } from "./tool-summary";
export { describeKinds } from "./tool-summary";
import {
  isVerificationTool,
  mutationSurface,
  noteMayStand,
  spacedFromLastNote,
  substantialNote,
  type MutationSurface,
  type StepNoteContext
} from "./step-narration";
import { swarmRest } from "./swarm-command";
import { helperLook, uniqueHelperName } from "./helper-names";
import { elapsedLabel, liveLine, reportFolds, reportLine, splitReport, swarmCount } from "./helper-lanes";
import { providerMark } from "./provider-logos";
import { showToast } from "./toast";
import { showRichMenu } from "./rich-menu";
import { formatReadRate, loadReadRate, nextReadRate, readAloud, saveReadRate } from "./read-aloud";
import { folderWords, isFolderReadError, routeDropped, type DroppedItem } from "./drop-routing";
import { bytesToBase64, droppedPaths, pasteName } from "./file-input";
import { createDictation } from "./dictation";
import { getDictationSettings } from "./dictation-settings";
import { polishCloudSpeech } from "./cloud-speech";
import {
  extractConversationHints,
  setPolishingState,
  showCorrectionEffect,
  type CorrectionEffectHandle
} from "./mic-correction-fx";
import { wireMicButton } from "./mic-button";
import {
  asksForVideo,
  improveVideoPrompt,
  isImproved,
  isReadFirst,
  readFirstPrompt,
  videoDefaults,
  VIDEO_LOOKS,
  withoutReadFirst,
  type VideoChoices,
  type TemplateVersion,
  type VideoLook
} from "./video-prompt";
import { renderVideoSteps, stepHead } from "./video-steps";
import { improveTaskPrompt, isTaskImproved, taskKind, type TaskKind } from "./task-prompt";
import { SITE_STYLES, siteStyleDetails, type SiteStyle } from "./site-styles";

/** What Improve would do with a draft: a film, a task of some kind, or nothing.
 *  A bug report about a video player is a fix, not a film. */
/**
 * A style's picker preview: a tiny page drawn in its own colours - a nav line,
 * a headline in its kind of type, a button in the brand colour and a card -
 * with the palette as dots in the corner.
 */
function siteMock(style: SiteStyle): HTMLDivElement {
  const p = style.palette;
  const frame = document.createElement("div");
  frame.className = "look-thumb site-mock";
  frame.setAttribute("aria-hidden", "true");
  frame.style.setProperty("--m-bg", p.bg);
  frame.style.setProperty("--m-surface", p.surface);
  frame.style.setProperty("--m-border", p.border);
  frame.style.setProperty("--m-text", p.text);
  frame.style.setProperty("--m-muted", p.muted);
  frame.style.setProperty("--m-brand", p.brand);
  frame.style.setProperty("--m-accent", p.accent);
  frame.style.setProperty("--m-font", style.previewFont);
  const part = (className: string, text = "") => {
    const el = document.createElement("div");
    el.className = className;
    el.textContent = text;
    return el;
  };
  const words = part("site-mock-words");
  words.append(part("site-mock-title", "Aa"), part("site-mock-line"), part("site-mock-line is-short"), part("site-mock-btn"));
  const body = part("site-mock-body");
  body.append(words, part("site-mock-card"));
  const dots = part("site-mock-dots");
  for (const colour of [p.brand, p.accent, p.text, p.surface]) {
    const dot = part("site-mock-dot");
    dot.style.background = colour;
    dots.appendChild(dot);
  }
  frame.append(part("site-mock-nav"), body, dots);
  return frame;
}

/**
 * "video" for a request to make a film: its Send opens the video steps, and it
 * gets no Improve. Words that only mention a video (a player, a complaint about
 * the last film) are an ordinary task, with Improve as usual.
 */
function improveKind(draft: string): "video" | TaskKind | null {
  if (!draft.trim()) return null;
  const kind = taskKind(draft);
  if (asksForVideo(draft) && kind !== "fix") return "video";
  return kind;
}

const TASK_NAMES: Record<TaskKind, string> = { web: "page", fix: "fix", app: "app", build: "task" };
import { paintPlan, planItemsFrom, type PlanItem } from "./chat-plan";
import { releaseClips, videoCard, videoChip } from "./video-card";
import { leafWordInto } from "./cover-art";
import { buildTemplateRow } from "./template-row";
import { setPathFolder } from "./path-links";
import { editCounts, editHunks } from "./edit-diff";
import { filesCard } from "./files-card";
import { filesChanged, withoutFilesLine, type FileChange, type FileStep } from "./files-changed";
import { resultHosts } from "./site-icons";
import { stepView, type StepView } from "./step-views";
import { plainStep } from "./step-words";
import { mountMascot } from "./mascot";
import { IS_MAC } from "../platform";

/** The leaf title's height, in ems of the welcome title's font size. */
const WELCOME_LEAF_EM = 1.7;

/**
 * Assistant replies are an ordered list of segments rather than a single text
 * blob. That is what lets thinking, text, tool activity, and subagents
 * interleave in the order they actually happened.
 */
export interface ThinkingSegment {
  kind: "thinking";
  text: string;
  startedMs: number;
  endedMs?: number;
  el?: HTMLDetailsElement;
  bodyEl?: HTMLElement;
  labelEl?: HTMLElement;
  /** The one line under the locked row: a thinking phrase, never the thought. */
  gistEl?: HTMLElement;
  /** When a provider outage began mid-thought, so the wait can be taken back
      out of the duration: the model was not thinking, it was unreachable. */
  waitedFromMs?: number;
  /** When words last landed in the live thought; a thought left open by a
      reload ends there (see openThinkingFor). */
  lastTextMs?: number;
  groupId?: string;
  /**
   * When the thought appeared, wall clock: orders it among its group's rows.
   * Not `startedMs` - that clock starts at the hand-off, which can come before
   * a note written just ahead of the thought. Saved.
   */
  at?: number;
}

export interface TextSegment {
  kind: "text";
  text: string;
  el?: HTMLElement;
  /**
   * A short step note the app tucked into a work group as one of its rows,
   * so the reply shows only a few notes (see `settleNote`). Saved, so a
   * reopened chat puts it back; `at` orders it among the group's rows.
   */
  groupId?: string;
  at?: number;
  /** At Max: when each block of this reply first appeared while streaming. */
  inkStarts?: number[];
  /**
   * While it streams: the start of the reply that is finished and already on
   * screen, and how many of the element's nodes it made. Never saved.
   */
  settled?: { source: string; nodes: number };
  /** The files line under the reply lists its files: its own "Files changed:" line is not shown. Never saved. */
  hideFilesLine?: boolean;
}

/**
 * Where the finished part of a streaming reply ends: just past its last blank
 * line outside a code block. The markdown renderer starts afresh at every such
 * line - a list closes, a table ends - so what comes before it draws exactly
 * the same alone as it does with the rest. `from` is a point already known to
 * be outside any code block. The last line may still be arriving, so it never
 * counts.
 */
/**
 * A reopened chat shows its latest messages only; the rest wait behind a
 * "Show earlier messages" row. Every message on screen costs the window work
 * on every frame (style, layout, painting), and a long chat kept all of them.
 */
const SHOWN_MESSAGES = 60;
/** Each "Show earlier messages" brings back this many more. */
const EARLIER_PAGE = 40;
/** A chat that grows past this many messages on screen puts its oldest away
 *  again (back to SHOWN_MESSAGES) when the next message is sent. */
const LIVE_MAX_MESSAGES = 120;

export function settledEnd(text: string, from = 0): number {
  let inCode = false;
  let end = from;
  let at = from;
  const lines = text.slice(from).split("\n");
  for (let index = 0; index < lines.length - 1; index++) {
    const line = lines[index];
    if (/^```([\w-]*)\s*$/.test(line)) inCode = !inCode;
    at += line.length + 1;
    if (!inCode && line.trim() === "") end = at;
  }
  return end;
}

export interface ToolSegment {
  kind: "tool";
  id: string;
  name: string;
  args: any;
  status: "running" | "ok" | "error";
  summary: string;
  detail?: string;
  depth: number;
  parentId: string | null;
  /**
   * When the card landed on screen. The OpenAI house look closes a finished
   * step's ring only when the step actually took a while, and this is the age
   * that rule reads. Not persisted: history never settles.
   */
  startedMs?: number;
  /** When the step started, wall clock: orders it among the group's thoughts. Saved. */
  at?: number;
  /** When it finished, wall clock: the group line's time reads it. Saved. */
  endedAt?: number;
  /** Chat side: still in flight when the run ended, so its row line is never ticked. Saved. */
  stopped?: boolean;
  el?: HTMLDetailsElement;
  labelEl?: HTMLElement;
  statusEl?: HTMLElement;
  bodyEl?: HTMLElement;
}

/**
 * Consecutive tool calls are folded into one collapsible activity block whose
 * header describes what the agent is doing. Expanding it reveals the tools.
 */
export interface ToolGroupSegment {
  kind: "group";
  id: string;
  items: ToolSegment[];
  status: "running" | "ok" | "error";
  depth: number;
  parentId: string | null;
  closed: boolean;
  el?: HTMLDetailsElement;
  labelEl?: HTMLElement;
  bodyEl?: HTMLElement;
  /** The group's sticker: the working tool's, or the burst's main kind once settled. */
  stickerEl?: HTMLElement;
  /** The files it touched and the lines its edits changed, beside the label. */
  detailEl?: HTMLElement;
  /** How long it took, at the end of the line ("running" while it works). */
  timeEl?: HTMLElement;
  /** When the group's line last followed a streaming thought (throttle). */
  paintedMs?: number;
  /** A step note being written inside this group right now: the line reads it live. */
  liveNote?: TextSegment;
}

export interface SubagentSegment {
  kind: "subagent";
  id: string;
  name: string;
  description: string;
  status: "running" | "ok" | "error";
  summary: string;
  depth: number;
  parentId: string | null;
  toolCalls: number;
  toolsUsed: string[];
  /** Streamed narration while the subagent runs; not persisted. */
  text?: string;
  /** The short name its row shows ("Home Builder"), worked out from `description`. */
  title?: string;
  el?: HTMLElement;
  childrenEl?: HTMLElement;
  statusEl?: HTMLElement;
  liveEl?: HTMLElement;
  /** The swarm card this helper sits under (saved with the chat). */
  swarm?: string;
  /** That card, found again while the chat is on screen. */
  swarmSegment?: SwarmSegment;
  /** When it started and ended, for the card's timer (saved with the chat). */
  startedMs?: number;
  endedMs?: number;
  /** The tools of its steps in order, for its count and kinds of work. Rebuilt on restore. */
  steps?: string[];
  /** The files its crew plan gave it, shown when its card opens (saved with the chat). */
  owns?: string[];
  /** Its row's figures (its steps, its time), its report, and its folded steps. */
  countEl?: HTMLElement;
  timeEl?: HTMLElement;
  reportEl?: HTMLElement;
  stepsEl?: HTMLDetailsElement;
  /** The summary the report was drawn from, so it is drawn again only when it changes. */
  reportDrawn?: string;
}

/**
 * The panel that holds the helpers of one step when three or more ran together:
 * "Helpers · 2 of 6 done · 4 working". Each helper's row sits inside it and
 * carries this id as its `swarm`.
 */
export interface SwarmSegment {
  kind: "swarm";
  id: string;
  /** Helpers the step started in all, the ones still waiting included. */
  total: number;
  /** How many work at the same time; the rest wait for a free place. */
  limit: number;
  /** The helpers' call ids, so each one's start joins this card. Live only. */
  members?: string[];
  /** Each member's brief, in the order of `members`, to name the ones waiting. Live only. */
  briefs?: string[];
  /** A crew's files, one list per member, in the order of `members`. Live only. */
  files?: string[][];
  /** The helpers that have mounted inside it. Live only. */
  helpers?: SubagentSegment[];
  /** The bar of one segment per helper beside the label, the run's clock, and the waiting helpers' rows. */
  barEl?: HTMLElement;
  timeEl?: HTMLElement;
  benchEl?: HTMLElement;
  /** The run is over: a helper that has not started by now never will. */
  ended?: boolean;
  /** Folded once every helper was back, so a later update does not shut it again. */
  folded?: boolean;
  el?: HTMLDetailsElement;
  labelEl?: HTMLElement;
  bodyEl?: HTMLElement;
}

/**
 * Stars on the tile while a picture or a clip is made. Some blink up anywhere,
 * swell from a speck to a random size and shrink away; every few seconds a
 * scan passes, a row of small stars lighting top to bottom. They stop when the
 * tile leaves the page.
 */
function twinkle(tile: HTMLElement) {
  const layer = () => {
    const element = document.createElement("div");
    element.className = "media-stars";
    tile.appendChild(element);
    return element;
  };
  const free = layer();
  const sweep = layer();
  const star = (into: HTMLElement, x: number, y: number, size: number, seconds: number, delay = 0) => {
    const item = document.createElement("i");
    item.style.setProperty("--x", `${x.toFixed(1)}%`);
    item.style.setProperty("--y", `${y.toFixed(1)}%`);
    item.style.setProperty("--s", `${size.toFixed(1)}px`);
    item.style.setProperty("--d", `${seconds.toFixed(2)}s`);
    if (delay) item.style.animationDelay = `${delay.toFixed(2)}s`;
    item.addEventListener("animationend", () => item.remove(), { once: true });
    into.appendChild(item);
  };
  /** Run `act` again and again, each after `wait()` ms, until the tile is gone. */
  const every = (wait: () => number, act: () => void) => {
    let away = 0;
    const run = () => {
      // A tile not on the page yet (a background chat) gets a few more looks.
      if (!tile.isConnected) {
        if (++away < 20) window.setTimeout(run, 600);
        return;
      }
      away = 0;
      if (!document.hidden && document.documentElement.dataset["motion"] !== "off") act();
      window.setTimeout(run, wait());
    };
    window.setTimeout(run, wait());
  };
  every(
    () => 220 + Math.random() * 340,
    () => {
      if (free.childElementCount < 14) {
        star(free, 6 + Math.random() * 88, 6 + Math.random() * 88, 8 + Math.random() * 22, 1.2 + Math.random() * 1.4);
      }
    }
  );
  // The scan: rows of small stars, each row lighting a moment after the one above.
  every(
    () => 3400,
    () => {
      const rows = 14;
      for (let row = 0; row < rows; row += 1) {
        const y = ((row + 0.5) / rows) * 100;
        for (let count = 2 + Math.floor(Math.random() * 3); count > 0; count -= 1) {
          star(sweep, 4 + Math.random() * 92, y, 5 + Math.random() * 7, 0.9, (row / rows) * 2.2 + Math.random() * 0.15);
        }
      }
    }
  );
}

/** What the placeholder says while a picture or a clip is made, in order. */
const MAKING_IMAGE_VERBS = ["Imagining...", "Composing...", "Sketching...", "Painting...", "Lighting...", "Detailing...", "Refining..."];
const MAKING_VIDEO_VERBS = ["Imagining...", "Storyboarding...", "Framing...", "Animating...", "Lighting...", "Adding sound...", "Rendering..."];

/** A screenshot the agent captured, rendered as a small ChatGPT-style preview. */
export interface ImageSegment {
  kind: "image";
  path: string;
  parentId: string | null;
  /** A picture the AI made for the user (generate_image): the result itself,
   *  so it stays in view when the finished work folds away. */
  keep?: boolean;
  /** A clip the AI made (generate_video): shown as a playable video card. */
  video?: boolean;
  /** Still being made: the block shows "Creating your image" over a
   *  shimmering placeholder until the tool that makes it answers. */
  pending?: boolean;
  /** The generate tool call this block belongs to. */
  toolId?: string;
  url?: string;
  el?: HTMLDetailsElement;
  imgEl?: HTMLImageElement;
  statusEl?: HTMLElement;
  /** The placeholder tile, kept while the made picture loads, then shaped to it. */
  landingEl?: HTMLElement;
  /** On screen (or near it) right now, so its picture should be loaded. */
  want?: boolean;
  /** Its picture is being fetched. */
  loading?: boolean;
  /** Fetches that came back as something the window could not draw. */
  tries?: number;
}

/** A muted, informational line such as "stopped at the step limit". */
export interface NoteSegment {
  kind: "note";
  text: string;
  /** Ultra's marks ahead of the words: one per helper on a helper line. */
  marks?: string[];
  /** A note that belongs to a work group sits inside it, at `at` among its steps. */
  groupId?: string;
  at?: number;
  el?: HTMLElement;
}

/** The run's checklist (update_plan): one per reply, updated in place. */
export interface PlanSegment {
  kind: "plan";
  id: string;
  items: PlanItem[];
  el?: HTMLElement;
}

export type Segment =
  | PlanSegment
  | ThinkingSegment
  | TextSegment
  | ToolSegment
  | ToolGroupSegment
  | ImageSegment
  | NoteSegment
  | SubagentSegment
  | SwarmSegment;

/** One answered question: what was asked, and what the user chose. */
export interface AnsweredPair {
  question: string;
  answer: string;
}

/** A one-off marker in the transcript: usage limits, account notices. */
export interface NoticeContent {
  title: string;
  lines: string[];
  /** Optional call-to-action rendered as a button at the end of the line. */
  actionLabel?: string;
  /**
   * How the notice draws: "auth" and "limit" ride the hairline rule the
   * compaction boundary introduced, "answered" records a question round as
   * one quiet line.
   */
  kind?: "auth" | "limit" | "answered";
  /** The decisions behind an "answered" notice. */
  answered?: AnsweredPair[];
  /** The raw words behind the notice, for support: a "Copy details" button copies them. */
  details?: string;
}

/** The collapsed "Thought for Xs" row that holds a reply's work trail. */
export interface FoldRow {
  el: HTMLDetailsElement;
  body: HTMLElement;
  label: HTMLElement;
  /** The Chat side's opened row: one plain line per step (`paintToolRow`). */
  steps?: HTMLElement;
}

export interface ChatMessageView {
  role: "user" | "assistant" | "system";
  text: string;
  /** Live, non-persisted card rendered in place of the message body. */
  notice?: NoticeContent;
  /** A live card the app drew itself (the /boost shop); never stored, never sent to the model. */
  card?: HTMLElement;
  /** The auto-compaction boundary: divider plus the folded-in briefing. */
  compaction?: { summary: string; tokensIn: number; tokensOut: number };
  /** Files the user attached to this message. */
  attachments?: AttachmentInfo[];
  /** A Chat-side user message sent with Research on: the report length it asked for. */
  research?: ResearchLength;
  /** Citation style picked when Research was on ("apa", "mla", "chicago", "ieee"). */
  citationStyle?: CitationStyle;
  segments?: Segment[];
  streaming?: boolean;
  /** A reply keeps the maker and effort it started with when the next-model picker changes. */
  runLook?: "mint" | "paper" | "star";
  runMax?: boolean;
  runAstra?: boolean;
  runAnthropic?: boolean;
  runLean?: boolean;
  /** Gemini 4 Argon: this run grows the parallel-agents panel while it thinks. */
  runArgon?: boolean;
  /** A reply that makes a picture or a clip: it shows only the placeholder, the
   *  result and the closing words - no thinking, steps or plan (.msg-making). */
  making?: "image" | "video";
  /** A house reply (marked as data-run-house on the message). */
  runHouse?: boolean;
  /** Fusion was on for this reply: read and search steps are shown as the
   *  GPT 6.1 Terra helper's work. Stamped when the reply starts, like the
   *  other run looks, so a later picker change never relabels old steps. */
  runFused?: boolean;
  /** The model this reply ran on, stamped at start. The step chips read it
   *  instead of the live picker, so switching models later cannot relabel a
   *  finished reply's steps. */
  runModel?: string;
  /** GPT-6 Astra's live thinking word shines green (FABLE's orange rides runLook). */
  runGlow?: "green" | "none";
  startedMs?: number;
  endedMs?: number;
  /** When the user sent it (wall clock, saved): the date and time of its hover line. */
  sentMs?: number;
  el?: HTMLElement;
  bodyEl?: HTMLElement;
  pendingEl?: HTMLElement;
  /** The live parallel-agents panel (Gemini 4 Argon), and when one last joined. */
  agentsPanel?: AgentsPanel;
  agentsLastAt?: number;
  /** The hover line under a finished reply: date, time, how long it took, Copy. */
  actionsEl?: HTMLElement;
  /** The "3 files changed" line under a reply that changed files (files-card.ts). */
  filesEl?: HTMLElement;
  /** How the run behind this reply ended; only a run that did not finish says so. */
  endState?: RunEnd;
  /** The finished reply's work trail lives in one "Thought for Xs" row. */
  foldRow?: FoldRow;
  /** Open tool-activity groups for this message, keyed by parent id. */
  groups?: Map<string, ToolGroupSegment>;
  /** A text stretch written after a work group, waiting to be judged a step
      note (tucked into the group) or a real message (it ends the group). */
  pendingNote?: TextSegment;
  /** How many notes already stand on their own in this reply (see
      `maxShownNotes`); the rest fold into their work groups. */
  notesShown?: number;
  /** Steps taken since the last note that stood on its own, so the few that
      show are spread through the run instead of bunched together. */
  stepsSinceNote?: number;
  /** Steps taken in this reply so far. */
  stepsTaken?: number;
  /** The newest note that stands on its own, and when it was written: the next
      one waits `NOTE_GAP_MS` and must not say the same thing again. */
  lastNote?: TextSegment;
  lastNoteMs?: number;
  /** Surfaces already mutated in this reply (`files`, `external`, `shell`). */
  mutatedSurfaces?: Set<MutationSurface>;
  /** True once verification (tests, typecheck, build) runs after mutations. */
  verifiedAfterChange?: boolean;
  /** True once the reply's initial checklist has been created. */
  planCreated?: boolean;
  /** Set while the model call is waiting out a transient provider failure. */
  /** `ownKey`: the provider's name when the run is on the user's own key. */
  reconnect?: { attempt: number; waitMs: number; reason: string; untilMs: number; ownKey?: string; cause?: ReconnectCause };
  /** The static part of the live row's label, so a phase change restarts its clock. */
  activityPhase?: string;
  /** When the live row's current phase began, for the ticking seconds count. */
  activitySinceMs?: number;
  /** When the model was handed the turn: the honest start of its next thought. */
  thinkFromMs?: number;
  /** The reply declared the goal achieved or waiting on the person (its line was trimmed). */
  goalMark?: GoalMark;
  /** Legacy persisted shape, migrated into segments on restore. */
  thoughts?: string;
  toolRuns?: any[];
}

type RunStyle = Required<Pick<ChatMessageView,
  "runLook" | "runMax" | "runAstra" | "runAnthropic" | "runLean" | "runArgon"
>>;

export interface Thread {
  id: string;
  title: string;
  updatedMs: number;
  messages: ChatMessageView[];
}

/**
 * The welcome copy and composer hint differ between the main conversation and
 * the side chat, so they are options rather than hard-coded strings.
 */
/** One message waiting for the current run to finish. */
export interface QueuedMessage {
  id: string;
  text: string;
  attachments: AttachmentInfo[];
  /**
   * True while the message is on its way into the running task: the row shows
   * it as handed over and stops offering edits until the run answers.
   */
  sending?: boolean;
  /** Set when a phone sent it, so its run keeps the desk's approval gate. */
  remote?: boolean;
  /** A goal's own continuation: it starts a run without a user bubble. */
  quiet?: boolean;
  /** Sent with /swarm: its run splits the job across helpers. */
  swarm?: boolean;
  /** Sent with Research on: its run writes a report of this length. */
  research?: ResearchLength;
  /** Sent with Research on: citation style ("apa", "mla", "chicago", "ieee"). */
  citationStyle?: CitationStyle;
}

/** Goal states: running toward it, resting, or achieved. */
export type GoalStatus = "active" | "paused" | "done";

/** The line a goal reply ends on: achieved, or waiting on the person. */
export type GoalMark = "done" | "blocked";

/** The persistent objective a chat carries from one turn to the next. */
export interface GoalView {
  text: string;
  status: GoalStatus;
}

export interface ChatOptions {
  welcomeTitle?: string;
  welcomeText?: string;
  /** Drawn in place of the empty chat's title (the Bridge side's row of agent marks). */
  welcomeHero?: () => HTMLElement;
  placeholder?: string;
  /** Only the main conversation owns the window-wide drop target. */
  acceptDrops?: boolean;
  /** Only a chat whose host runs them turns slash commands into a menu. */
  commands?: boolean;
  /** The empty screen is a start page: the box under the name, then a row of website templates (onTemplate starts one). */
  templates?: boolean;
  /**
   * The model's thinking can be opened and read (Bridge chats: the user's own
   * agent, so its thoughts are theirs). Everywhere else thinking stays locked.
   */
  showThoughts?: boolean;
  /** Every step narration stands in the reply, never inside a steps group (Bridge). */
  notesStandOut?: boolean;
}

/**
 * Small copies of the newest pictures a run looked at or made, for the phone's
 * copy of the chat (path -> JPEG data URL; "" when the file could not be drawn).
 * Made once each, here, and never written to the thread file.
 */
const phoneThumbs = new Map<string, string>();
const phoneThumbsMaking = new Set<string>();
const PHONE_THUMBS = 4;
/** Longest edge and JPEG quality, tried in turn until the copy fits PHONE_THUMB_CHARS. */
const PHONE_THUMB_STEPS: Array<[number, number]> = [
  [480, 0.7],
  [360, 0.62],
  [260, 0.55],
  [180, 0.5]
];
/** Four copies stay well inside the phone snapshot's 250K ceiling, leaving room for the conversation. */
const PHONE_THUMB_CHARS = 20_000;

async function phoneThumbFrom(image: HTMLImageElement): Promise<string> {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return "";
  for (const [edge, quality] of PHONE_THUMB_STEPS) {
    const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight, 1));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    // JPEG has no see-through: a transparent picture sits on white, not black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= PHONE_THUMB_CHARS) return url;
  }
  return "";
}

async function makePhoneThumb(path: string): Promise<string> {
  const image = new Image();
  image.src = await api.imagePreview(path);
  await image.decode();
  return phoneThumbFrom(image);
}

/** A thought's one-line gist: its newest bold heading ("**Reading the files**"), else its first line. */
export function thoughtGist(text: string): string {
  const tail = text.length > 4000 ? text.slice(-4000) : text;
  const headings = [...tail.matchAll(/\*\*([^*\n]{3,120})\*\*/g)].map((match) => match[1].trim());
  const headSlice = text.length > 600 ? text.slice(0, 600) : text;
  const line = headings.at(-1) ?? headSlice.split("\n").map((item) => item.trim()).find(Boolean) ?? "";
  const plain = line.replace(/[*_`#>]+/g, "").trim();
  return plain.length > 110 ? `${plain.slice(0, 107).trimEnd()}...` : plain;
}

/** Human size for an attachment chip: "2.4 MB", "18 KB", ... */
export const SEALS_SEND = new Set<string>([
  "assistant_chunk",
  "reasoning_chunk",
  "tool_call",
  "tool_result",
  "subagent_start",
  "subagent_end",
  "steered",
  "steer_returned",
  "ask",
  "confirm",
  "completed",
  "cancelled",
  "error",
]);

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function iconForKind(kind: string): string {
  if (kind === "image") return "image";
  if (kind === "video") return "film";
  if (kind === "audio") return "music";
  return "file";
}

/**
 * Dropped files come through the renderer as bytes, which is only reasonable
 * for modest sizes; bigger ones should go through the paperclip (path based).
 */
const DROP_BYTES_LIMIT = 48 * 1024 * 1024;

/** How one run ended: finished, stopped by the person, out of usage, or failed. */
export interface RunEnd {
  kind: "done" | "stopped" | "partial" | "limit" | "full" | "free" | "failed";
  /** What the app itself checked on the run's work; saved with the chat. */
  proof?: RunProof;
  /** Free time's own sentence when it turned the run away: the phone's copy shows it. */
  reason?: string;
}

/** What a live run is blocked on, if anything: it cannot go on without the person. */
export type RunWait = "answer" | "approval" | null;

/** A paste this long lands as a "Pasted text" chip instead of filling the box. */
const PASTE_FOLD_CHARS = 1500;
const PASTE_FOLD_LINES = 25;
/** A sent message longer than this shows folded in its bubble, with "Show more". */
const BUBBLE_FOLD_CHARS = 1200;
const BUBBLE_FOLD_LINES = 14;

/**
 * Pasted text travels inside the message itself, between these plain lines:
 * the model reads it in every kind of chat (a file attachment would need a
 * tool to open), it stays in the saved history, and the bubble can fold it
 * back into a chip.
 */
const PASTE_OPEN = "--- Pasted text ---";
const PASTE_CLOSE = "--- End of pasted text ---";
const PASTE_BLOCK = /\n*--- Pasted text ---\n([\s\S]*?)\n--- End of pasted text ---/g;

/** A message's own words, apart from the text blocks pasted into it. */
/** The notes the app itself writes into a reply's history (main.ts workLog). */
const APP_NOTE_HEAD = "[Work done in this turn]";
const APP_NOTE_ENDINGS = new Set([
  "(The user stopped this run before it finished.)",
  "(This run ended on an error.)",
  "(This run stopped at the usage limit.)"
]);

/**
 * A reply with the app's own history notes taken out. The app appends a
 * "[Work done in this turn]" log to each reply it sends back as history; a weak
 * model can copy that shape into its answer instead of calling tools, which
 * then reads as work that never ran. Those lines never belong in a reply, so
 * they are dropped wherever a reply is painted or sent back as history.
 */
export function withoutAppNotes(text: string): string {
  if (!text.includes(APP_NOTE_HEAD) && ![...APP_NOTE_ENDINGS].some((note) => text.includes(note))) {
    return text;
  }
  const kept: string[] = [];
  let inLog = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === APP_NOTE_HEAD) {
      inLog = true;
      continue;
    }
    if (APP_NOTE_ENDINGS.has(trimmed)) continue;
    if (inLog) {
      // The log is a run of "- step" lines; the first other line ends it.
      if (trimmed.startsWith("- ") || trimmed === "") continue;
      inLog = false;
    }
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function splitPasted(text: string): { typed: string; pastes: string[] } {
  const pastes: string[] = [];
  const typed = text.replace(PASTE_BLOCK, (_match, body: string) => {
    pastes.push(body);
    return "";
  });
  return { typed: typed.trim(), pastes };
}

/** The message as sent: the typed words, then each pasted block. */
function joinPasted(typed: string, pastes: string[]): string {
  const blocks = pastes.map((paste) => `${PASTE_OPEN}\n${paste}\n${PASTE_CLOSE}`);
  return [typed, ...blocks].filter(Boolean).join("\n\n");
}

function lineCount(text: string): number {
  return text.split("\n").length;
}

/** "42 lines · 3,120 characters" */
function pasteSize(text: string): string {
  const lines = lineCount(text);
  return `${lines} line${lines === 1 ? "" : "s"} · ${text.length.toLocaleString()} characters`;
}

/**
 * How close to the true bottom the reader has to be before the view starts
 * following new output again. A tight value matters: a generous one re-pins
 * while the reader is still reading, and the follow then drags them back down.
 */
const BOTTOM_EPSILON_PX = 8;
/** A pause longer than this between wheel turns starts a new burst. */
const WHEEL_BURST_MS = 250;

/**
 * Streaming text past this much in one repaint drops to every other frame.
 * A big reply can afford 30fps of text; full-rate markdown on it costs more
 * than the eye can see, and scroll frames need that time more.
 */
const STREAM_HEAVY_CHARS = 24_000;

/**
 * The longest rest a streaming repaint takes after an expensive one, in ms.
 *
 * A repaint rebuilds the live reply and then reads the transcript's height to
 * follow it, so its cost grows with the reply and with everything above it. In
 * a long chat that can be most of a frame, and painting every frame then leaves
 * the main thread nothing for the scroll, the Stop button or the page's own
 * liveness beat - the window reads as frozen and the watchdog eventually
 * reloads it. Resting after a costly paint keeps streaming to a share of the
 * thread instead of all of it, and the cap bounds the rest: a chat that is
 * merely large keeps updating several times a second rather than stalling.
 */
const STREAM_REST_MAX_MS = 250;

/**
 * Copying a file in Explorer puts its path on the clipboard, and pasting that
 * into the box means the file, not the words. A single absolute path to a
 * media file is the shape worth catching; everything else pastes as text.
 */
const PASTED_MEDIA_PATH =
  /^(?:[a-z]:[\\/]|\\\\)[^\r\n]*\.(?:mp4|webm|mov|mkv|avi|m4v|wmv|mpg|mpeg|mp3|wav|ogg|m4a|flac|aac|opus|png|jpg|jpeg|gif|webp|bmp|avif|ico)$/i;

/** Past-tense verb used in the collapsed activity summary. */
export const TOOL_DONE: Record<string, string> = {
  read_file: "Read",
  write_file: "Wrote",
  edit_file: "Edited",
  list_dir: "Listed",
  glob: "Found files",
  grep: "Searched",
  web_search: "Searched the web",
  generate_image: "Generated an image",
  generate_video: "Generated a video",
  request_full_power: "Asked for full power",
  remember: "Updated memory",
  use_skill: "Used skill",
  save_skill: "Saved skill",
  browser_open: "Opened the page",
  browser_read: "Read the page",
  browser_click: "Clicked",
  browser_type: "Typed",
  browser_press: "Pressed a key",
  browser_scroll: "Scrolled",
  browser_hover: "Hovered",
  browser_drag: "Dragged",
  browser_upload: "Attached files",
  browser_screenshot: "Snapped the page",
  browser_sequence: "Ran browser steps",
  make_dir: "Created a folder",
  delete_path: "Deleted",
  move_path: "Moved",
  copy_path: "Copied",
  run_command: "Ran a command",
  command_output: "Read a background command",
  command_stop: "Stopped a background command",
  check_project: "Checked the code",
  git_init: "Initialized git",
  git_add_all: "Staged changes",
  git_commit: "Committed",
  git_status: "Checked git",
  task: "Delegated a subtask",
  crew: "Planned the crew",
  pi_run: "Spawned sub agents",
  pi_install: "Installed a package",
  pi_list: "Checked packages",
  ask_user: "Asked you",
  take_screenshot: "Captured a screenshot",
  watch_video: "Watched the video",
  view_image: "Looked at the image",
  done: "Finished",
  desktop_move: "Moved the pointer",
  desktop_click: "Clicked",
  desktop_drag: "Dragged",
  desktop_draw: "Drew",
  desktop_scroll: "Scrolled",
  desktop_type: "Typed",
  desktop_keys: "Pressed keys",
  desktop_find: "Found it on screen",
  desktop_screens: "Listed screens",
  desktop_windows: "Listed windows",
  desktop_focus: "Brought a window forward",
  desktop_launch: "Opened",
  desktop_wait: "Waited",
  desktop_sequence: "Ran desktop steps",
  helper: "Helper finished"
};

/**
 * On an OpenAI house name, a finished step closes its ring with a check only
 * when it ran at least this long. A burst of quick hops - ten greps in two
 * seconds - should read as one motionless streak, not ten popping checks.
 */
const MINT_SETTLE_MIN_MS = 1_500;

/**
 * A message's hover line: "9/12/2026-9:11 AM", plus "-3m 21s" for a reply.
 * Month first and a 12-hour clock, whatever the machine's region says, so the
 * line reads the same on every PC; a part that was never recorded is left out.
 */
function stampText(at?: number, tookMs = 0): string {
  const parts: string[] = [];
  if (at && at > 0) {
    const when = new Date(at);
    const hour = when.getHours();
    const minute = String(when.getMinutes()).padStart(2, "0");
    parts.push(
      `${when.getMonth() + 1}/${when.getDate()}/${when.getFullYear()}`,
      `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`
    );
  }
  if (tookMs > 0) parts.push(formatDuration(tookMs));
  return parts.join("-");
}

/** Compact counts for the compaction divider; exact digits there read as noise. */
function formatTokenCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(value);
}

/** The divider's token tally: "· 136.4K in · 8.3K out", or "" when unreported. */
function compactionCounts(data: { tokensIn: number; tokensOut: number }): string {
  const parts: string[] = [];
  if (data.tokensIn > 0) parts.push(`${formatTokenCount(data.tokensIn)} in`);
  if (data.tokensOut > 0) parts.push(`${formatTokenCount(data.tokensOut)} out`);
  return parts.length > 0 ? `· ${parts.join(" · ")}` : "";
}

/** "mcp__github__create_issue" -> "github: create issue". */
export function connectorStep(name: string): string | null {
  if (!name.startsWith("mcp__")) return null;
  const [connector, ...tool] = name.slice(5).split("__");
  return `${connector}: ${tool.join("__").replace(/_/g, " ")}`;
}

/** The argument a step is best described by, first usable field wins. */
const STEP_DETAIL_FIELDS = [
  "title",
  "description",
  "objective",
  "task",
  "name",
  "question",
  "prompt",
  "message",
  "command",
  "cmd",
  "queries",
  "query",
  "pattern",
  "url",
  "uri",
  "file_path",
  "path",
  "from",
  "target",
  "window",
  "source",
  "text",
  "action"
];

/**
 * Settle the steps a saved reply left running - the same "interrupted" a
 * failed run shows (`settleRunning`), on data only, before anything is drawn.
 * Returns whether any step was still running.
 */
export function settleStaleRunning(segments: Segment[]): boolean {
  let found = false;
  const settle = (step: ToolSegment | SubagentSegment) => {
    if (step.status !== "running") return;
    step.status = "ok";
    step.summary = step.summary || "interrupted";
    found = true;
  };
  for (const segment of segments) {
    if (segment.kind === "group") {
      segment.items.forEach(settle);
      if (segment.status === "running") {
        segment.status = segment.items.some((item) => item.status === "error") ? "error" : "ok";
        found = true;
      }
    } else if (segment.kind === "tool" || segment.kind === "subagent") {
      settle(segment);
    }
  }
  return found;
}

/** Whitespace collapsed, ends trimmed, at most `max` characters with an ellipsis. */
function oneLine(value: string, max = 160): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** "src/app.ts", "TODO", "Run focused tests": what this one step is about. */
export function stepDetail(segment: ToolSegment): string {
  const args = (segment.args ?? {}) as Record<string, unknown>;
  for (const field of STEP_DETAIL_FIELDS) {
    // A browser step's `target` is only "chrome" or "pane": what it clicks or types says more.
    if (field === "target" && segment.name.startsWith("browser_")) continue;
    // What is typed may be a password or a code: it never reaches the row or its hover (step-words.ts).
    if (field === "text" && segment.name.endsWith("_type")) continue;
    const value = args[field];
    if (typeof value === "string" && value.trim()) return oneLine(value);
    if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")) {
      const joined = oneLine((value as string[]).join(", "));
      if (joined) return joined;
    }
  }
  if (segment.name.startsWith("browser_")) {
    for (const field of ["ref", "selector", "key"]) {
      const value = args[field];
      if (typeof value === "string" && value.trim()) return oneLine(value);
    }
  }
  return connectorStep(segment.name) ?? "";
}

/** The short name a step's row leads with: "Read", "Grep", "Run". */
function stepName(name: string): string {
  const connector = connectorStep(name);
  if (connector) return connector.split(":")[0];
  if (name.startsWith("browser_")) return "Browser";
  if (name.startsWith("desktop_")) return "Computer";
  if (name.startsWith("git_")) return "Git";
  const names: Record<string, string> = {
    read_file: "Read",
    grep: "Grep",
    glob: "Glob",
    list_dir: "List",
    write_file: "Write",
    edit_file: "Edit",
    make_dir: "Folder",
    delete_path: "Delete",
    move_path: "Move",
    copy_path: "Copy",
    run_command: "Run",
    command_output: "Output",
    command_stop: "Stop",
    check_project: "Check",
    web_search: "Search",
    take_screenshot: "Screenshot",
    request_full_power: "Access",
    generate_image: "Image",
    generate_video: "Video",
    watch_video: "Video",
    view_image: "Image",
    task: "Subagent",
    crew: "Crew plan",
    pi_run: "Subagent",
    pi_install: "Package",
    pi_list: "Packages",
    helper: "Helper",
    ask_user: "Ask",
    use_skill: "Skill",
    save_skill: "Skill",
    remember: "Memory",
    done: "Done"
  };
  return names[name] ?? name;
}

/**
 * A step's own row, in plain words where the tool has them ("Read lib.rs",
 * "Searched the code for “TODO”", a command's own description); otherwise its
 * short name and what it is on: "Mcp · create_issue".
 */
export function stepLabel(segment: ToolSegment): string {
  const plain = plainStep(segment.name, segment.args ?? {}, segment.status === "running");
  if (plain) return plain;
  const detail = stepDetail(segment) || (segment.status === "running" ? "" : oneLine(segment.summary ?? ""));
  return detail ? `${stepName(segment.name)} · ${detail}` : stepName(segment.name);
}

/** A working group's line: the live step's kind, then what it is on. */
export function describeRunning(segment: ToolSegment): string {
  const plain = plainStep(segment.name, segment.args ?? {}, true);
  if (plain) return plain;
  const category = workCategory(segment.name) ?? "tools";
  const detail = stepDetail(segment);
  const label = WORK_LABELS[category][0];
  return detail ? `${label} · ${detail}` : label;
}

/** A finished group's line: counted summary of the kinds of work its steps did (`describeKinds`). */
export function describeGroup(items: ToolSegment[]): string {
  return describeKinds(items.map((item) => item.name));
}

/**
 * The lines a burst's edits added and removed, counted from what each edit
 * sent: a replacement counts the lines it really changed (the same count its
 * own row and red and green view show), a written file adds all of its lines.
 * A failed edit changed nothing.
 */
export function groupDiff(items: ToolSegment[]): { added: number; removed: number } {
  const lines = (text: unknown) => (typeof text === "string" && text ? text.split("\n").length : 0);
  let added = 0;
  let removed = 0;
  for (const item of items) {
    if (item.status === "error") continue;
    const args = item.args ?? {};
    if (item.name === "write_file") added += lines(args.content);
    if (item.name === "edit_file") {
      const counts = editCounts(args);
      added += counts.added;
      removed += counts.removed;
    }
  }
  return { added, removed };
}

/** How long a burst took, first step to last: "0.4s", "8.1s", "2m 7s". */
export function groupTime(items: ToolSegment[]): string {
  const starts = items.map((item) => item.at ?? 0);
  const ends = items.map((item) => item.endedAt ?? 0);
  // A step from an older save has no end time: the line shows none.
  if (items.length === 0 || starts.includes(0) || ends.includes(0)) return "";
  const ms = Math.max(...ends) - Math.min(...starts);
  if (ms < 0) return "";
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : formatDuration(ms);
}

/** The group line's detail: "+18 −4" when edits or writes changed lines. */
function paintGroupDetail(el: HTMLElement, items: ToolSegment[]) {
  const { added, removed } = groupDiff(items);
  const key = `${added}|${removed}`;
  if (el.dataset["key"] === key) return;
  el.dataset["key"] = key;
  el.textContent = "";
  const part = (className: string, text: string) => {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    el.appendChild(span);
  };
  if (added) part("group-added", `+${added}`);
  if (removed) part("group-removed", `−${removed}`);
}

/** A step's own view: an edit's red and green lines, any other step's own kind of view (step-views.ts). */
export function paintStepBody(el: HTMLElement, segment: ToolSegment) {
  const diff = segment.name === "edit_file" && segment.status !== "error";
  el.classList.add("step-view");
  el.classList.toggle("edit-diff", diff);
  if (diff) paintEditDiff(el, segment);
  else paintStepView(el, stepView(segment.name, segment.args ?? {}, segment.status, segment.summary ?? "", segment.detail));
}

/** A reply's file steps, as the files line reads them (files-changed.ts). */
function fileSteps(segments: Segment[]): FileStep<ToolSegment>[] {
  // A file's last line break does not start another line.
  const lines = (text: unknown) => (typeof text === "string" && text ? text.replace(/\n$/, "").split("\n").length : 0);
  return segments
    .flatMap((segment) => (segment.kind === "tool" ? [segment] : segment.kind === "group" ? segment.items : []))
    .map((segment) => {
      const counts =
        segment.name === "edit_file"
          ? editCounts(segment.args)
          : { added: segment.name === "write_file" ? lines(segment.args?.content) : 0, removed: 0 };
      // write_file says whether the file is new; older saved chats do not.
      const created = /"created":\s*(true|false)/.exec(segment.detail ?? "")?.[1];
      return {
        name: segment.name,
        args: segment.args,
        ok: segment.status === "ok",
        created: created === undefined ? undefined : created === "true",
        ...counts,
        ref: segment
      };
    });
}

/** The run's own check found every changed file on disk as written (agent.rs verify_before_done). */
const SAVED_NOTE = /^Verified: the .*saved on disk as written\.$/;

/** An edit row's "+2 −2" and a five-square bar of green and red, after its name. */
function paintEditCounts(segment: ToolSegment, show: boolean) {
  const head = segment.labelEl?.parentElement;
  if (!head) return;
  const { added, removed } = show ? editCounts(segment.args) : { added: 0, removed: 0 };
  let el = head.querySelector<HTMLElement>(":scope > .edit-counts");
  if (added + removed === 0) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("span");
    el.className = "edit-counts";
    segment.labelEl!.after(el);
  }
  const key = `${added}|${removed}`;
  if (el.dataset["key"] === key) return;
  el.dataset["key"] = key;
  el.textContent = "";
  const part = (className: string, text: string) => {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    el!.appendChild(span);
  };
  if (added) part("group-added", `+${added}`);
  if (removed) part("group-removed", `−${removed}`);
  // As a code review sums a file up: five squares split green and red by
  // share, grey left over when fewer than five lines changed.
  const total = added + removed;
  const filled = Math.min(5, total);
  const green = Math.round((filled * added) / total);
  const bar = document.createElement("span");
  bar.className = "edit-bar";
  bar.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 5; i++) {
    const square = document.createElement("i");
    square.className = i < green ? "bar-add" : i < filled ? "bar-del" : "bar-none";
    bar.appendChild(square);
  }
  el.appendChild(bar);
}

/** Sites asked for a logo per line; the first three that have one show (app.css). */
const SITE_ICON_ASK = 5;

/** Each site's logo, asked once per window; a site with none is asked again next search. */
const siteIconCache = new Map<string, Promise<string | null>>();

/**
 * A web search's site logos, set just after a sticker: small round pictures
 * of the sites it found, each shown only once its logo has arrived, so a site
 * with none leaves no gap and the next site takes its place.
 */
function paintSiteIcons(badge: Element | null | undefined, hosts: string[]) {
  if (!badge) return;
  const next = badge.nextElementSibling;
  let row = next instanceof HTMLElement && next.classList.contains("site-icons") ? next : null;
  if (hosts.length === 0) {
    row?.remove();
    return;
  }
  const key = hosts.join(" ");
  if (row?.dataset["key"] === key) return;
  if (!row) {
    row = document.createElement("span");
    row.className = "site-icons";
    badge.after(row);
  }
  row.dataset["key"] = key;
  row.textContent = "";
  for (const host of hosts) {
    const logo = document.createElement("img");
    logo.alt = host;
    logo.title = host;
    logo.hidden = true;
    row.appendChild(logo);
    let ask = siteIconCache.get(host);
    if (!ask) {
      ask = api.siteIcon(host).catch(() => null).then((src) => {
        if (!src) siteIconCache.delete(host);
        return src;
      });
      siteIconCache.set(host, ask);
    }
    void ask.then((src) => {
      if (!src) {
        logo.remove();
        return;
      }
      logo.src = src;
      logo.hidden = false;
    });
  }
}

/** The sites a burst's finished web searches found, in order, once each. */
function groupHosts(items: ToolSegment[]): string[] {
  const hosts: string[] = [];
  for (const item of items) {
    if (item.name !== "web_search" || item.status !== "ok") continue;
    for (const host of resultHosts(item.detail, SITE_ICON_ASK)) if (!hosts.includes(host)) hosts.push(host);
  }
  return hosts.slice(0, SITE_ICON_ASK);
}

/**
 * An edit's body as a code review shows it: the file's path, then each changed
 * part of the file - line numbers, removed lines in red, added in green, the
 * changed words inside them brighter (`edit-diff.ts`).
 */
function paintEditDiff(el: HTMLElement, segment: ToolSegment) {
  const hunks = editHunks(segment.args, segment.detail);
  const key = JSON.stringify(hunks);
  if (el.dataset["key"] === key) return;
  el.dataset["key"] = key;
  el.textContent = "";
  const path = segment.args?.path;
  if (typeof path === "string" && path) {
    const file = document.createElement("div");
    file.className = "view-head";
    file.textContent = path;
    el.appendChild(file);
  }
  for (const hunk of hunks) {
    const part = document.createElement("div");
    part.className = "diff-hunk";
    for (const line of hunk) {
      const row = document.createElement("div");
      row.className = `diff-line diff-${line.kind}`;
      const num = document.createElement("span");
      num.className = "diff-num";
      num.textContent = line.num === undefined ? "" : String(line.num);
      const sign = document.createElement("span");
      sign.className = "diff-sign";
      sign.textContent = line.kind === "add" ? "+" : line.kind === "del" ? "−" : "";
      const text = document.createElement("span");
      text.className = "diff-text";
      if (line.mark) {
        const [from, to] = line.mark;
        const word = document.createElement("mark");
        word.textContent = line.text.slice(from, to);
        text.append(line.text.slice(0, from), word, line.text.slice(to));
      } else {
        // An empty line still takes a line's height.
        text.textContent = line.text || " ";
      }
      row.append(num, sign, text);
      part.appendChild(row);
    }
    el.appendChild(part);
  }
}

/** Lines an opened step shows before its "Show all". */
const VIEW_LINES_SHOWN = 12;

/** `text` into `el`, the parts in `marks` wrapped in <mark>; an empty line keeps its height. */
function paintMarked(el: HTMLElement, text: string, marks: [number, number][] | undefined) {
  if (!marks?.length) {
    el.textContent = text || " ";
    return;
  }
  let at = 0;
  for (const [from, to] of marks) {
    if (from < at) continue;
    const word = document.createElement("mark");
    word.textContent = text.slice(from, to);
    el.append(text.slice(at, from), word);
    at = to;
  }
  el.append(text.slice(at));
}

/**
 * An opened step as its kind of work reads (`step-views.ts`): a bar saying what
 * it was on, a command after a "$", its lines - numbered when they come from a
 * file, the first dozen with a "Show all" for the rest - links, labelled rows,
 * and a closing note. Redrawn only when what it shows changes, so an opened
 * "Show all" stays open while the step runs on.
 */
function paintStepView(el: HTMLElement, view: StepView) {
  const key = `view:${JSON.stringify(view)}`;
  if (el.dataset["key"] === key) return;
  el.dataset["key"] = key;
  el.textContent = "";
  const add = (parent: HTMLElement, tag: string, className: string, text?: string) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.appendChild(node);
    return node;
  };
  if (view.head || view.chip) {
    const head = add(el, "div", "view-head");
    if (view.head) add(head, "span", "view-title", view.head);
    if (view.chip) add(head, "span", `view-chip ${view.chip.good ? "good" : "bad"}`, view.chip.text);
  }
  if (view.command) {
    const command = add(el, "div", "view-cmd");
    add(command, "span", "view-prompt", "$ ");
    command.append(view.command);
  }
  // A tool's own fields first, then any list it returned.
  if (view.rows?.length) {
    const grid = add(el, "div", "view-rows");
    for (const [name, value] of view.rows) {
      add(grid, "span", "view-key", name);
      add(grid, "span", "view-value", value);
    }
  }
  const folded: HTMLElement[] = [];
  let shown = 0;
  for (const group of view.groups) {
    const box = add(el, "div", "view-group");
    if (group.title) add(box, "div", "view-group-title", group.title);
    let boxShown = 0;
    for (const line of group.lines) {
      const numbered = line.num !== undefined;
      const row = add(box, "div", `view-line${numbered ? " numbered" : ""}${line.kind ? ` view-${line.kind}` : ""}`);
      if (numbered) add(row, "span", "diff-num", String(line.num));
      paintMarked(add(row, "span", "view-text"), line.text, line.marks);
      if (line.tag) add(row, "span", "view-tag", line.tag);
      if (shown++ >= VIEW_LINES_SHOWN) {
        row.hidden = true;
        folded.push(row);
      } else {
        boxShown++;
      }
    }
    // A file whose every hit is folded away folds with them, title and all.
    if (boxShown === 0) {
      box.hidden = true;
      folded.push(box);
    }
  }
  const foldedLines = folded.filter((node) => node.classList.contains("view-line")).length;
  if (foldedLines) {
    const more = add(el, "button", "view-more", `${foldedLines} more ${foldedLines === 1 ? "line" : "lines"} · Show all`);
    (more as HTMLButtonElement).type = "button";
    more.addEventListener("click", (event) => {
      event.preventDefault();
      for (const node of folded) node.hidden = false;
      more.remove();
    });
  }
  if (view.links?.length) {
    const list = add(el, "div", "view-links");
    for (const link of view.links) {
      const item = add(list, "div", "view-link");
      const title = add(item, "a", "view-link-title", link.title) as HTMLAnchorElement;
      title.href = link.url;
      title.title = link.url;
      // The app's own window never navigates away: links open in the browser.
      title.addEventListener("click", (event) => {
        event.preventDefault();
        void api.openExternal(link.url);
      });
      add(item, "span", "view-site", link.site);
      if (link.snippet) add(item, "div", "view-snippet", link.snippet);
    }
  }
  if (view.note) add(el, "div", `view-note${view.bad ? " bad" : ""}`, view.note);
}

/**
 * A burst's sticker: the working tool's while one runs, else the sticker that
 * the burst's steps wore most - the first to reach that count wins, so it never
 * flickers.
 */
function groupSticker(items: ToolSegment[], running: ToolSegment | undefined): string {
  if (running) return toolSticker(running.name, running.args);
  const counts = new Map<string, number>();
  let best: string | null = null;
  for (const item of items) {
    if (item.name === "done") continue;
    const picked = toolSticker(item.name, item.args);
    const count = (counts.get(picked) ?? 0) + 1;
    counts.set(picked, count);
    if (best === null || count > (counts.get(best) ?? 0)) best = picked;
  }
  return best ?? toolSticker(items[0]?.name ?? "", items[0]?.args);
}

/**
 * Put a row into a group's body by when it happened (`data-at`), so a reopened
 * chat shows thoughts and steps in their real order. Live rows arrive in order
 * and simply land last.
 */
function placeByTime(container: HTMLElement, row: HTMLElement) {
  // A folded group is not drawn, and measuring it would still lay out the
  // whole page - once per row, which is what made long runs drag.
  if (container.closest("details:not([open])")) {
    placeRow(container, row);
    return;
  }
  // An opened, capped group follows new rows only while its reader sits at
  // its bottom; scrolled up to read, it stays put.
  const following = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
  placeRow(container, row);
  if (following && container.scrollHeight > container.clientHeight) {
    container.scrollTop = container.scrollHeight;
  }
}

function placeRow(container: HTMLElement, row: HTMLElement) {
  const at = Number(row.dataset["at"] ?? 0);
  if (at > 0) {
    for (const child of Array.from(container.children) as HTMLElement[]) {
      const childAt = Number(child.dataset["at"] ?? 0);
      if (childAt > at) {
        container.insertBefore(row, child);
        return;
      }
    }
  }
  container.appendChild(row);
}

/** A note's line: Ultra's marks first, then the words. */
/** How the steps row says a looping reply was thrown away and tried again. */
const RETRY_NOTE = "Tried a step again";

function paintNote(segment: NoteSegment) {
  if (!segment.el) return;
  segment.el.textContent = "";
  for (const name of segment.marks ?? []) {
    const drawn = mark(name);
    if (drawn) segment.el.appendChild(drawn);
  }
  const text = segment.marks?.length ? ` ${segment.text}` : segment.text;
  segment.el.appendChild(document.createTextNode(text));
}

/** Ultra's helper line: a mark per helper (up to three), then plain words. */
function helperNote(names: string[]): { marks: string[]; text: string } {
  const list =
    names.length > 1
      ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
      : names[0];
  return {
    marks: new Array<string>(Math.min(names.length, 3)).fill("launch"),
    text: `${list} started working`
  };
}

/**
 * A helper's row, into `row`: its status mark, its name and brief over one
 * line of words, its steps and its time. A helper still waiting for a spot
 * gets the same cells, so every column lines up (app.css).
 */
function helperRow(row: HTMLElement, name: string, brief: string) {
  const cell = (className: string, text = "") => {
    const element = document.createElement("span");
    element.className = className;
    element.textContent = text;
    return element;
  };
  const status = cell("subagent-status");
  status.setAttribute("role", "img");
  const desc = cell("subagent-desc", brief);
  desc.title = brief;
  const top = cell("helper-top");
  top.append(cell("subagent-label", name), desc);
  const live = cell("subagent-live");
  const main = cell("helper-main");
  main.append(top, live);
  const count = cell("helper-count");
  const time = cell("helper-time");
  row.append(status, main, count, time);
  return { status, live, count, time };
}

/**
 * The line a finished goal declares itself with: "GOAL DONE" (bold or not, any
 * case) on a line of its own. It used to have to be the reply's very last
 * line, but the app appends its own "Verified before done" report after the
 * model's words - so the marker was never last, the goal never closed, and
 * goal mode built the same thing again and again. Any line of its own counts
 * now, and only that line is taken out of the reply.
 */
const GOAL_DONE_LINE = /^[ \t]*(?:\*\*|__)?[ \t]*GOAL[ \t]+(DONE|BLOCKED)\.?[ \t]*(?:\*\*|__)?[ \t]*$/im;

/** The reply without its goal line and which one it was, or null when it has none. */
function withoutGoalMarker(text: string): { text: string; mark: GoalMark } | null {
  const match = GOAL_DONE_LINE.exec(text);
  if (!match) return null;
  const before = text.slice(0, match.index).replace(/\s+$/, "");
  const after = text.slice(match.index + match[0].length).replace(/^\s+/, "");
  const mark: GoalMark = match[1].toUpperCase() === "BLOCKED" ? "blocked" : "done";
  return { text: after ? `${before}\n\n${after}` : before, mark };
}

/** One entry of the composer's "/" menu. */
export interface SlashCommand {
  name: string;
  icon: string;
  hint: string;
}

/** The composer's own slash commands; the user's skills are added after them.
 *  main.ts (appCommand) does what each one says. */
export const SLASH_COMMANDS: SlashCommand[] = [
  {
    name: "/goal",
    icon: "spark",
    hint: "Set an objective this chat keeps working toward"
  },
  { name: "/ask", icon: "chat", hint: "Ask a side question while this reply keeps working" },
  { name: "/plan", icon: "list", hint: "Switch to Plan mode, with your task after it" },
  { name: "/swarm", icon: "fork", hint: "Split a big task across helpers, sized to the job" },
  { name: "/review", icon: "eye", hint: "Review this chat's changes and fix what is wrong" },
  { name: "/security-review", icon: "shield", hint: "Check the project for security holes and fix them" },
  { name: "/rewind", icon: "rewind", hint: "Undo the file changes the last reply made" },
  { name: "/compact", icon: "archive", hint: "Fold the older chat into a summary to save tokens" },
  { name: "/clear", icon: "plus", hint: "Start a new chat (this one stays in the sidebar)" },
  { name: "/init", icon: "file", hint: "Write project notes the AI reads every time" },
  { name: "/model", icon: "refresh", hint: "Choose the model" },
  { name: "/effort", icon: "sliders", hint: "Set how hard the AI thinks, e.g. /effort high" },
  { name: "/fast", icon: "forward", hint: "Turn the model's Fast switch on or off" },
  { name: "/usage", icon: "clock", hint: "See your usage and free time left" },
  { name: "/tour", icon: "eye", hint: "Take the one-minute tour of the app again" },
  { name: "/help", icon: "menu", hint: "List every command" }
];

/** Shown in the "/" menu only while boosts are on; main.ts opens the shop locally. */
const BOOST_COMMAND: SlashCommand = { name: "/boost", icon: "zap", hint: "Order social media boosts, paid from your Balance" };

/** How many rows the "/" menu shows at once. */
const SLASH_MENU_ROWS = 8;

export class Chat {
  node: HTMLElement;
  transcript: HTMLElement;
  composerBox: HTMLElement;
  input: HTMLTextAreaElement;
  sendBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  jumpBtn: HTMLButtonElement;
  topBtn: HTMLButtonElement;
  private jumpStack: HTMLElement;
  /** One tick per message sent, down the right edge: where you are, and a way back to any turn. */
  private rail: TurnRail;
  controls: HTMLElement;
  controlsSlot: HTMLElement;
  /** The chat's token usage and context meters, under the chat box. */
  private meter = new TokenMeter();
  /** The knowledge graph's brain, at the start of the status line. It glows
   *  while this chat's AI works; the folder is read when it is needed, since
   *  the chat learns its project after it is built. */
  private brain = new BrainButton(() => this.projectFolder?.() ?? null);
  /** Whether this run changed a file, so the graph catches up after it. */
  private brainEdits = false;

  /** This chat is being thrown away (a discarded draft, a deleted chat, or one
   *  put away on a project switch): unhook the brain so its poll and its
   *  watcher do not outlive it. A chat deleted mid-run never sees its reply
   *  end, so its live clock is stopped here too. */
  dispose() {
    if (this.node.querySelector(".msg-listen.is-speaking")) readAloud.stop();
    this.brain.remove();
    this.pageListeners.abort();
    this.stopLiveClock();
    this.dictation.cancel();
    this.polishGen += 1;
    this.correctionFx?.clear();
    this.correctionFx = null;
    setPolishingState(this.composerBox, false);
    this.mic?.dispose();
  }
  /** Listeners this chat puts on the whole page, taken off again by dispose(). */
  private pageListeners = new AbortController();
  running = false;
  onSend: ((text: string, attachments: AttachmentInfo[], profile?: AgentMode, research?: ResearchLength, citationStyle?: CitationStyle) => void) | null = null;
  onStop: (() => void) | null = null;
  /** A template card was picked on the empty screen: start a project from it. */
  onTemplate: ((id: string) => void | Promise<void>) | null = null;
  /** Pending-queue actions: reorder, delete, or promote one to the front. */
  onQueueReorder: ((ids: string[]) => void) | null = null;
  onQueueRemove: ((id: string) => void) | null = null;
  onQueuePromote: ((id: string) => void) | null = null;
  /** Hand one pending message to the task that is running right now. */
  onQueueSend: ((id: string) => void) | null = null;
  /** Save an edited pending message. The host owns the queue, so it repaints. */
  onQueueEdit: ((id: string, text: string) => void) | null = null;
  /** Goal-bar actions: the host owns the goal, so it applies and repaints. */
  onGoalAction: ((action: "pause" | "resume" | "clear") => void) | null = null;
  /** A made picture was edited in place, so the chat should be saved. */
  onPictureEdited: (() => void) | null = null;
  /** Chat side: open an answer inside the side-by-side Document Editor. */
  onOpenDoc: ((text: string) => void) | null = null;
  /** Chat side: toggle the side-by-side Document Editor from the composer. */
  onToggleDoc: (() => void) | null = null;
  /** Chat side: exit temporary private mode into a normal saved chat. */
  onExitPrivate: (() => void) | null = null;
  /** Chat side: hand an answer off into a fresh Code Mode chat to build it. */
  onMoveToCode: ((text: string) => void) | null = null;
  private docBtn: HTMLButtonElement | null = null;
  attachBtn: HTMLButtonElement;
  /** "Improve": shown while the draft reads like a task request. A video request has none: its Send opens the video steps. */
  private improveBtn: HTMLButtonElement;
  /** The draft before the last improve, kept while the box still holds the improved text. */
  private improveUndo: { original: string; improved: string } | null = null;
  /** True while Improve's AI rewrite is on its way (the box is read-only). */
  private improving = false;
  /** The look picker a video request's Send opens: the reference videos a film can copy. */
  private lookPicker!: HTMLDivElement;
  /** The template set the look picker's switch names; null until it is touched (the words decide). */
  private videoVersion: TemplateVersion | null = null;
  /** Repaints the switch to the words' version when a new video ask opens. */
  private paintVersion: (version: TemplateVersion) => void = () => {};
  /** Improve's style picker for a website: the ready-made styles a page can be built to. */
  private stylePicker!: HTMLDivElement;
  /** Improve's questions, when the request lacks facts only the user has. */
  private improveAsk!: HTMLDivElement;
  /** Counts Improve runs, so a stopped one's late answer is dropped. */
  private improveRun = 0;
  /**
   * A video request that was sent while the video steps ask their questions:
   * its words show in the chat (`shown`; null mid-run), and its run starts
   * with the answers. Null when no steps are waiting.
   */
  /** The video steps open under a read-first reply: the ask, and the card holding them. */
  private videoHold: { text: string; attachments: AttachmentInfo[]; card: HTMLDivElement; steps: HTMLDivElement; choices?: VideoChoices } | null = null;
  /** Read-first replies that already had their steps, so a second run end never opens them twice. */
  private videoOffered = new WeakSet<ChatMessageView>();
  /** The composer's microphone: speech in, words in the box. */
  private micBtn!: HTMLButtonElement;
  private mic: { dispose(): void; keyHold(): void } | null = null;
  private dictation = createDictation();
  /** The live dictation words in the box, replaced as they are refined. */
  private spokenRange: { start: number; text: string } | null = null;
  private polishGen = 0;
  private correctionFx: CorrectionEffectHandle | null = null;
  tray: HTMLElement;
  private queuePanel: HTMLElement;
  private queueList: HTMLElement;
  private queueCount: HTMLElement;
  private dropOverlay: HTMLElement;
  /** Files staged in the composer, waiting to be sent. */
  private pending: AttachmentInfo[] = [];
  /** What the live run waits on; the activity row says so instead of "Thinking". */
  private waiting: RunWait = null;
  /** Long pastes waiting as "Pasted text" chips; sent inside the message. */
  private pastes: string[] = [];
  /** Ctrl+Shift+V was pressed: the next paste goes into the box as it is. */
  private plainPaste = false;
  /** The queue as last painted, so a row can be rebuilt without the host. */
  private queueItems: QueuedMessage[] = [];
  /** The goal bar above the composer, and the pieces it needs to repaint. */
  private goalBar: HTMLElement;
  private goalChip: HTMLElement;
  private goalTextEl: HTMLElement;
  private goalPauseBtn: HTMLButtonElement;
  private goalPlayBtn: HTMLButtonElement;
  private goalEditBtn: HTMLButtonElement;
  private goalNewBtn: HTMLButtonElement;
  /** The goal's words, kept for the edit button. */
  private goalText = "";
  /**
   * Ultra's standing invitation: with the bar armed and no goal, the next
   * message becomes the objective itself.
   */
  private goalArmed = false;
  /** The command menu under a leading "/" in the composer, and its state. */
  private slashMenu: HTMLElement;
  /** Escape hides the menu until the next keystroke. */
  private slashDismissed = false;
  /** The timer that takes the light off the goal bar again. */
  private goalShineTimer: number | undefined;
  /** Helper lanes whose timer still counts, and the one interval that ticks them. */
  private liveLanes = new Set<SubagentSegment>();
  private laneTimer: number | undefined;
  /** The pending row currently open for typing, if any. */
  private editingId: string | null = null;
  private acceptDrops: boolean;
  /** Whether the "/" menu is offered at all: the host must run the commands. */
  private commands: boolean;
  private messages: ChatMessageView[] = [];
  private openText: TextSegment | null = null;
  private openThinking: ThinkingSegment | null = null;
  private pinnedToBottom = true;
  /** Where the transcript last settled, so an upward move can be spotted. */
  private lastScrollTop = 0;
  /** Wheel turns closer together than WHEEL_BURST_MS are one burst (onWheel). */
  /** Messages before this index are not on the page ("Show earlier messages"). */
  private hiddenBefore = 0;
  private earlierRow: HTMLElement | null = null;
  private wheelBurstUntil = 0;
  private wheelSteersManually = false;
  /** Transcript offset kept across a detach, where the layout drops it. */
  private savedScrollTop: number | null = null;
  /** Signed-out state: the composer hint points at the login. */
  private authLocked = false;
  /** Whether the end-of-trial wall is up for this chat. */
  private trialEnded = false;
  private trialFreeHaiku = false;
  private basePlaceholder: string;
  private welcomeTitle: string;
  private welcomeText: string;
  private readonly welcomeHero: (() => HTMLElement) | null;
  /** A button under the empty chat's line (the Chat side's plan lock), or none. */
  private welcomeAction: { label: string; run: () => void } | null = null;
  /** Tap-to-try ideas under the empty chat's line (the Chat side's). */
  private welcomeIdeas: ChatIdea[] | null = null;
  /** A Chat-side chat: no slash commands, Improve, goal or video steps (setChatSide). */
  private chatSide = false;
  /** A Bridge-side chat: no HORMACHUELOS Improve/goal/look/slash helpers (setBridgeSide). */
  private bridgeSide = false;
  private lastThoughtGistAtMs = 0;
  /** The Chat side's Research toggle and its length chips: built by setChatSide, never on the Code side. */
  private researchBox: HTMLElement | null = null;
  private researchBtn: HTMLButtonElement | null = null;
  private researchChips: HTMLElement | null = null;
  private researchStyleBtn: HTMLButtonElement | null = null;
  private researching = false;
  private researchLength: ResearchLength = DEFAULT_LENGTH;
  private researchStyle: CitationStyle = loadCitationStyle();
  /** Temporary private chat banner mounted above transcript when ephemeral mode is on. */
  private ephemeralBanner: HTMLElement | null = null;
  /** The hero card, shown only while the conversation is still empty. */
  private welcome: HTMLElement | null = null;
  /** This chat's empty screen is a start page with a template row under the box. */
  private offerTemplates = false;
  private templateRow: HTMLElement | null = null;
  /**
   * A reply streams in hundreds of small chunks. Re-rendering the markdown and
   * forcing a scroll on every one of them is what made the window stutter while
   * text arrived, so chunk work is queued and painted at most once per frame.
   */
  private dirtyText = new Set<TextSegment>();
  private dirtyThinking = new Set<ThinkingSegment>();
  /** How much of each live thought is already painted, for delta appends. */
  private thinkingPainted = new WeakMap<ThinkingSegment, number>();
  /** Thinking can be opened and read (ChatOptions.showThoughts). */
  private readonly showThoughts: boolean;
  /** Narration never tucks into a steps group (ChatOptions.notesStandOut). */
  private readonly notesStandOut: boolean;
  private streamFrame: number | undefined;
  /** Flips on skipped frames so a very large reply repaints at half rate. */
  private streamPaintFlip = false;
  /** The timer a costly repaint schedules instead of the next frame. */
  private streamDelay: number | undefined;
  /** What the last streaming repaint cost, which decides the rest after it. */
  private streamPaintMs = 0;
  private autoGrowFrame: number | undefined;
  /** The once-a-second clock behind the live row's "Thinking 45s" label. */
  private liveTimer: number | undefined;
  /**
   * The send that just left, editable until the run's first activity lands:
   * the model has not read it yet, so pulling it back costs nothing. The
   * affordance on the sent bubble drops away the moment anything arrives.
   */
  private recallable: { user: ChatMessageView; assistant: ChatMessageView } | null = null;
  /** What a recall does to the run it started - stop it; wired by main.ts. */
  private onRecall: (() => void) | null = null;
  /** A recalled send's run still ends with its own event; nothing is left on
   * screen for it to settle, so it is swallowed instead of painting an empty
   * stopped reply. */
  private swallowEnd = false;

  /** Ultra mode: marks and plain-word progress instead of raw tool talk. */
  private ultra = false;
  /**
   * Fast mode: the trail stays on screen while the run works - a tool's row
   * included - and folds away the moment the run settles, narration and all.
   */
  private fast = false;
  /**
   * Agentic mode: the trail is the work, so the same rule holds - nothing
   * folds while the run is live, and the whole trail folds when it settles.
   */
  private agentic = false;
  /** The house model wears its own light - and its top effort reads lean. */
  private astra = false;
  private effort = DEFAULT_EFFORT;
  /** Fusion on the next run: it sets the depth, so the Max look comes off. */
  private fusion = false;
  /** The chat's model id, for the Max look every house name shares. */
  /** The guessed next message shown in an empty box, or null. */
  private suggestion: string | null = null;
  /** Answers to the question the last reply ended on, on a card under it. */
  private choices: HTMLDivElement | null = null;
  /** A suggestion typing set aside: erasing back to an empty box brings it back. */
  private heldSuggestion: string | null = null;
  private field!: HTMLDivElement;
  private ghost!: HTMLDivElement;
  private ghostText!: HTMLSpanElement;
  private activeModel = "";
  private activeProvider = "";
  /** A house name credited to OpenAI wears the mint sheet and its motion. */
  private openaiHouse = false;
  /** A single run may span several replies after a question or compaction. */
  private runStyle: RunStyle | null = null;
  /** The "helpers started working" line still collecting names in this burst. */
  private helperBurst: { segment: NoteSegment; names: string[]; timer: number } | null = null;

  constructor(options: ChatOptions = {}) {
    this.welcomeTitle = options.welcomeTitle ?? "HORMACHUELOS";
    this.welcomeHero = options.welcomeHero ?? null;
    this.acceptDrops = options.acceptDrops ?? false;
    this.offerTemplates = options.templates ?? false;
    this.commands = options.commands ?? false;
    this.showThoughts = options.showThoughts ?? false;
    this.notesStandOut = options.notesStandOut ?? false;
    this.welcomeText =
      options.welcomeText ??
      "Choose a model and start a conversation. How much the AI may do before it asks - Ask first, Approve for me, or Full access - is in the mode menu under the message box.";
    this.node = document.createElement("section");
    this.node.className = "chat";
    this.transcript = document.createElement("div");
    this.transcript.className = "transcript";
    this.composerBox = document.createElement("div");
    this.composerBox.className = "composer";
    const rail = document.createElement("div");
    rail.className = "composer-inner";
    this.input = document.createElement("textarea");
    this.input.className = "composer-input";
    this.input.rows = 1;
    this.basePlaceholder =
      options.placeholder ?? "Ask HORMACHUELOS to build something...";
    this.input.placeholder = this.basePlaceholder;
    // The suggested next message: gray text where the placeholder sits, shown
    // only in an empty box. Tab or Right arrow takes it, and so does a click on
    // its Tab badge; typing sets it aside until the box is empty again, and Esc
    // puts it away for good. A click anywhere else still
    // lands in the box, so starting your own message never fills in the guess.
    // It is never sent by itself.
    this.ghost = document.createElement("div");
    this.ghost.className = "composer-ghost";
    this.ghost.hidden = true;
    this.ghostText = document.createElement("span");
    this.ghostText.className = "composer-ghost-text";
    const ghostKey = document.createElement("kbd");
    ghostKey.textContent = "Tab";
    ghostKey.title = "Use this message";
    this.ghost.append(this.ghostText, ghostKey);
    ghostKey.addEventListener("mousedown", (event) => event.preventDefault());
    ghostKey.addEventListener("click", () => this.acceptSuggestion());
    this.field = document.createElement("div");
    this.field.className = "composer-field";
    this.field.append(this.ghost, this.input);
    this.sendBtn = document.createElement("button");
    this.sendBtn.className = "btn-send";
    this.sendBtn.title = "Send";
    this.sendBtn.appendChild(icon("arrowUp", 18));
    this.stopBtn = document.createElement("button");
    this.stopBtn.className = "btn-stop";
    this.stopBtn.title = "Stop (Esc)";
    this.stopBtn.appendChild(icon("stop", 16));
    this.stopBtn.hidden = true;
    // A pair of scroll shortcuts, stacked above the composer: up goes to the
    // first message, down goes to the last. Each appears only when its
    // destination is off screen.
    this.jumpStack = document.createElement("div");
    this.jumpStack.className = "jump-stack";
    this.topBtn = document.createElement("button");
    this.topBtn.className = "jump-top";
    this.topBtn.title = "Scroll to the first message";
    this.topBtn.appendChild(icon("chevron", 16));
    this.topBtn.hidden = true;
    this.jumpBtn = document.createElement("button");
    this.jumpBtn.className = "jump-latest";
    this.jumpBtn.title = "Scroll to the last message";
    this.jumpBtn.appendChild(icon("chevron", 16));
    this.jumpBtn.hidden = true;
    this.jumpStack.appendChild(this.jumpBtn);
    this.rail = new TurnRail(
      this.transcript,
      () => this.railTurns(),
      () => this.pinnedToBottom,
      () => {
        this.pinnedToBottom = false;
      }
    );
    // Staged attachments sit between the prompt and the control strip.
    this.tray = document.createElement("div");
    this.tray.className = "attach-tray";
    this.tray.hidden = true;
    this.attachBtn = document.createElement("button");
    this.attachBtn.className = "btn-attach";
    this.attachBtn.title = "Attach files (or paste / drop them)";
    this.attachBtn.appendChild(icon("paperclip", 17));
    // Dictation: the words land in the box like typing, to read before sending.
    this.micBtn = document.createElement("button");
    this.micBtn.type = "button";
    this.micBtn.className = "btn-mic";
    this.micBtn.title = "Speak instead of typing - click to start, click to stop";
    this.micBtn.appendChild(icon("mic", 17));
    // Improve: fills a task (a page, a fix, an app) in with the details the app
    // checks before done (task-prompt.ts). A video request gets no Improve - its
    // Send opens the video steps. The result lands in the box to read and edit - it is
    // never sent by itself - and a second click puts the original back.
    this.improveBtn = document.createElement("button");
    this.improveBtn.type = "button";
    this.improveBtn.className = "btn-improve";
    this.improveBtn.appendChild(icon("spark", 15));
    const improveLabel = document.createElement("span");
    improveLabel.textContent = "Improve";
    this.improveBtn.appendChild(improveLabel);
    this.improveBtn.hidden = true;
    this.dropOverlay = document.createElement("div");
    this.dropOverlay.className = "drop-overlay";
    this.dropOverlay.hidden = true;
    // Pending messages live above the composer, so a run in flight shows what
    // is waiting rather than pretending those messages were already sent.
    this.queuePanel = document.createElement("div");
    this.queuePanel.className = "queue-panel";
    this.queuePanel.hidden = true;
    const queueHead = document.createElement("div");
    queueHead.className = "queue-head";
    this.queueCount = document.createElement("span");
    this.queueCount.className = "queue-count";
    const queueHint = document.createElement("span");
    queueHint.className = "queue-hint";
    queueHint.textContent = "Drag to reorder - double-click a message to edit";
    queueHead.appendChild(this.queueCount);
    queueHead.appendChild(queueHint);
    this.queueList = document.createElement("div");
    this.queueList.className = "queue-list";
    this.queuePanel.appendChild(queueHead);
    this.queuePanel.appendChild(this.queueList);
    // The goal's bar lives inside the composer box, on the line above typing:
    // the objective, its state, and the controls for it - pause, resume, edit,
    // clear.
    this.goalBar = document.createElement("div");
    this.goalBar.className = "goal-bar";
    this.goalBar.hidden = true;
    const goalIcon = document.createElement("span");
    goalIcon.className = "goal-icon";
    goalIcon.appendChild(icon("spark", 14));
    this.goalChip = document.createElement("span");
    this.goalChip.className = "goal-chip";
    this.goalTextEl = document.createElement("span");
    this.goalTextEl.className = "goal-text";
    const goalActions = document.createElement("div");
    goalActions.className = "goal-actions";
    this.goalPauseBtn = document.createElement("button");
    this.goalPauseBtn.type = "button";
    this.goalPauseBtn.title = "Pause the goal";
    this.goalPauseBtn.appendChild(icon("pause", 13));
    this.goalPlayBtn = document.createElement("button");
    this.goalPlayBtn.type = "button";
    this.goalPlayBtn.title = "Resume the goal";
    this.goalPlayBtn.appendChild(icon("play", 13));
    this.goalEditBtn = document.createElement("button");
    this.goalEditBtn.type = "button";
    this.goalEditBtn.title = "Edit the goal";
    this.goalEditBtn.appendChild(icon("edit", 13));
    // Switching to a different task: a fresh /goal line replaces this one.
    this.goalNewBtn = document.createElement("button");
    this.goalNewBtn.type = "button";
    this.goalNewBtn.title = "Start a new goal (replaces this one)";
    this.goalNewBtn.appendChild(icon("plus", 13));
    const goalClearBtn = document.createElement("button");
    goalClearBtn.type = "button";
    goalClearBtn.title = "Clear the goal";
    goalClearBtn.appendChild(icon("x", 13));
    goalActions.appendChild(this.goalPauseBtn);
    goalActions.appendChild(this.goalPlayBtn);
    goalActions.appendChild(this.goalEditBtn);
    goalActions.appendChild(this.goalNewBtn);
    goalActions.appendChild(goalClearBtn);
    // What the bar is for, in plain words, for anyone who wonders.
    goalIcon.title =
      "Goal: the AI keeps working toward this on its own, turn after turn, until it is done - then the goal clears itself. To switch to a different task, press + or type /goal and the new task.";
    this.goalBar.appendChild(goalIcon);
    this.goalBar.appendChild(this.goalChip);
    this.goalBar.appendChild(this.goalTextEl);
    this.goalBar.appendChild(goalActions);
    this.goalPauseBtn.addEventListener("click", () => this.onGoalAction?.("pause"));
    this.goalPlayBtn.addEventListener("click", () => this.onGoalAction?.("resume"));
    this.goalEditBtn.addEventListener("click", () => this.beginGoalEdit());
    goalClearBtn.addEventListener("click", () => this.onGoalAction?.("clear"));
    this.goalNewBtn.addEventListener("click", () => {
      if (this.input.value.trim()) {
        showToast("Clear the draft in the box first, then start the new goal");
        this.focusInput();
        return;
      }
      this.beginGoalCommand();
    });
    const dropLabel = document.createElement("div");
    dropLabel.className = "drop-overlay-label";
    dropLabel.appendChild(icon("paperclip", 20));
    const dropText = document.createElement("span");
    dropText.textContent = "Drop files to attach";
    dropLabel.appendChild(dropText);
    this.dropOverlay.appendChild(dropLabel);
    // Two rows: the prompt on top, then a control strip holding the model
    // picker on the left and Send/Stop on the right.
    this.controls = document.createElement("div");
    this.controls.className = "composer-controls";
    this.controlsSlot = document.createElement("div");
    this.controlsSlot.className = "composer-slot";
    const controlsSpacer = document.createElement("div");
    controlsSpacer.className = "composer-spacer";
    this.controls.appendChild(this.controlsSlot);
    this.controls.appendChild(controlsSpacer);
    this.controls.appendChild(this.improveBtn);
    this.controls.appendChild(this.attachBtn);
    this.controls.appendChild(this.micBtn);
    this.controls.appendChild(this.sendBtn);
    this.controls.appendChild(this.stopBtn);
    // The goal lives inside the composer box, on the line above typing, so an
    // active objective is part of the chatbox rather than something beside it.
    rail.appendChild(this.goalBar);
    rail.appendChild(this.tray);
    rail.appendChild(this.field);
    rail.appendChild(this.controls);
    this.composerBox.appendChild(rail);
    // The chat's token usage (with its cache hit rate) and how full the
    // model's window is, on a quiet status line under the box.
    this.composerBox.appendChild(this.meter.node);
    this.meter.node.prepend(this.brain.node);
    // Typing "/" opens a small menu of the composer's commands; picking one
    // fills the box in. It floats over the transcript, so the cue never shifts
    // the composer under the reader's hands.
    this.slashMenu = document.createElement("div");
    this.slashMenu.className = "slash-menu";
    this.slashMenu.hidden = true;
    this.composerBox.appendChild(this.slashMenu);
    // The look picker opens inside a reply (offerVideoSteps), never over the composer.
    this.lookPicker = this.buildLookPicker();
    this.stylePicker = this.buildStylePicker();
    this.composerBox.appendChild(this.stylePicker);
    this.improveAsk = document.createElement("div");
    this.improveAsk.className = "look-picker improve-ask";
    this.improveAsk.hidden = true;
    this.improveAsk.setAttribute("role", "dialog");
    this.improveAsk.setAttribute("aria-label", "A few details for Improve");
    this.composerBox.appendChild(this.improveAsk);
    this.node.appendChild(this.transcript);
    // Only the down arrow comes back, centred above the box: the turn rail's
    // first tick already takes the reader to the top.
    this.node.appendChild(this.jumpStack);
    this.node.appendChild(this.rail.node);
    this.node.appendChild(this.queuePanel);
    this.node.appendChild(this.composerBox);
    this.node.appendChild(this.dropOverlay);

    this.sendBtn.addEventListener("click", () => this.dispatch());
    this.stopBtn.addEventListener("click", () => this.requestStop());
    this.attachBtn.addEventListener("click", () => void this.pickFiles());
    // Press and hold to record, a click for hands-free, right-click for the microphone.
    this.mic = wireMicButton(this.micBtn, this.dictation, (text, final) => this.insertSpoken(text, final));
    this.improveBtn.addEventListener("mousedown", (event) => event.preventDefault());
    this.improveBtn.addEventListener("click", () => this.toggleImprove());
    // Improve's style picker closes on Escape or a click anywhere outside it.
    // Escape also stops an Improve under way, and puts its questions away -
    // only in the chat on screen. The video steps in a reply stay: the ask is
    // already sent, and sending anything else puts them away.
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (!this.composerBox.isConnected || this.composerBox.getClientRects().length === 0) return;
      if (this.dictation.recording) {
        event.preventDefault();
        this.dictation.stop();
      } else if (this.improving) {
        event.preventDefault();
        this.cancelImprove();
      } else if (!this.improveAsk.hidden) {
        event.preventDefault();
        this.closeImproveAsk();
        this.focusInput();
      } else if (!this.stylePicker.hidden) {
        event.preventDefault();
        this.closeStylePicker();
      }
    }, { signal: this.pageListeners.signal });
    document.addEventListener("mousedown", (event) => {
      const target = event.target as Node;
      if (!this.stylePicker.hidden && !this.stylePicker.contains(target) && !this.improveBtn.contains(target)) {
        this.closeStylePicker();
      }
    }, { signal: this.pageListeners.signal });
    // Pasting a screenshot or a copied file attaches it instead of typing.
    this.input.addEventListener("paste", (event) => this.onPaste(event));
    // Ctrl+Shift+V is the usual "paste as plain text", so it skips the chip.
    this.input.addEventListener("keydown", (event) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "v") this.plainPaste = true;
    });
    // Only the main conversation accepts window-wide drops.
    if (this.acceptDrops) this.installDropFallback();
    this.topBtn.addEventListener("click", () => {
      this.pinnedToBottom = false;
      // Jump straight there: an animated scroll across a long conversation is
      // both dizzying and it keeps running while the wheel fights it.
      this.transcript.scrollTop = 0;
      this.syncJumpButtons();
    });
    this.jumpBtn.addEventListener("click", () => {
      this.pinnedToBottom = true;
      this.scrollEnd(true);
    });
    this.input.addEventListener("keydown", (e) => {
      // Up in an empty box pulls the just-sent message back for editing while
      // the model has not started on it - the same recall the bubble's Edit
      // runs.
      if (e.key === "ArrowUp" && this.input.value === "" && this.recallable) {
        e.preventDefault();
        this.recallSent();
        return;
      }
      // Suggested answers showing and the box empty: Ctrl+Enter sends the
      // first, Esc puts them away.
      if (this.choices?.isConnected && this.input.value.trim() === "") {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          const first = this.choices.querySelector<HTMLElement>(".reply-choice")?.dataset["text"];
          if (first) this.sendChoice(first);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          this.clearChoices();
          return;
        }
      }
      // A suggested message in an empty box: Tab or Right arrow takes it, Esc
      // puts it away. Nothing is sent from here.
      if (this.suggestion !== null && this.input.value === "") {
        if (e.key === "Tab" || e.key === "ArrowRight") {
          e.preventDefault();
          this.acceptSuggestion();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          this.clearSuggestion();
          return;
        }
      }
      // With the command menu open, Tab takes the completion, and Enter takes
      // it too while the command is only half-typed. A fully typed "/goal" is
      // a finished command, so Enter sends it and the app answers with what it
      // still needs - otherwise Enter would keep filling in the same name and
      // the box would never send. Escape puts the menu away.
      if (!this.slashMenu.hidden) {
        const typed = this.input.value.toLowerCase();
        const match = this.slashMatch(typed);
        if (e.key === "Tab" || (e.key === "Enter" && match !== null && typed !== match.name)) {
          e.preventDefault();
          this.completeSlashCommand(match?.name);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          this.slashDismissed = true;
          this.syncSlashMenu();
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this.dispatch();
      }
    });
    this.input.addEventListener("input", () => {
      this.slashDismissed = false;
      // Typing sets a suggestion aside; erasing everything brings it back.
      // Suggested answers stay up: the person may still want one.
      if (this.input.value !== "") this.holdSuggestion();
      else this.restoreSuggestion();
      this.syncImproveButton();
      this.autoGrow();
    });
    // Clicking away puts the cue away too; a click on the cue itself never
    // blurs the box (its mousedown is prevented), so completing still works.
    this.input.addEventListener("blur", () => {
      this.slashDismissed = true;
      this.syncSlashMenu();
    });
    // Scrolling must stay usable while a reply streams, so an upward wheel turn
    // hands control over immediately: waiting for the scroll event is too late,
    // because the streaming frame runs first, still sees "pinned", and pulls
    // the view back down under the reader's hand. The listener stays active
    // because a wheel over a thought or tool block is steered here too.
    this.transcript.addEventListener("wheel", (event) => this.onWheel(event), {
      passive: false
    });
    // The scrollbar can be dragged without any wheel event, and a touchpad
    // glide arrives over several frames, so both directions are read from the
    // position itself: drifting away from the bottom hands the view back to
    // the reader, and reaching the bottom re-pins it to the stream.
    this.transcript.addEventListener(
      "scroll",
      () => {
        const el = this.transcript;
        if (this.isAtBottom()) this.pinnedToBottom = true;
        else if (el.scrollTop < this.lastScrollTop - 1) this.pinnedToBottom = false;
        this.lastScrollTop = el.scrollTop;
        this.syncJumpButtons();
        this.rail.track();
      },
      { passive: true }
    );
    // A link in a reply is a citation, not a destination for this window: a
    // click hands the address to the system browser. One delegated listener
    // is enough because streaming replaces a reply's markup on every frame,
    // and listeners bound to the links themselves would be wiped with it.
    this.transcript.addEventListener("click", (event) => this.openLink(event));
    this.transcript.addEventListener("auxclick", (event) => this.openLink(event));
    this.showWelcome();
  }

  /** Each message on screen that the user sent, with the reply that answered it. */
  private railTurns(): RailTurn[] {
    const turns: RailTurn[] = [];
    let open: RailTurn | null = null;
    for (const message of this.messages) {
      if (message.role === "user" && message.el?.isConnected) {
        open = { el: message.el, prompt: message.text, reply: () => "" };
        turns.push(open);
      } else if (message.role === "assistant" && open) {
        open.reply = () => message.text || message.bodyEl?.textContent || "";
        open = null;
      }
    }
    return turns;
  }

  private isAtBottom(): boolean {
    const el = this.transcript;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_EPSILON_PX;
  }

  /**
   * One wheel turn: an upward turn hands control to the reader immediately, so
   * the streaming follow cannot undo it a frame later, and coming back down
   * onto the live edge re-pins the view.
   *
   * A wheel landing on a long thought or tool output drives the conversation
   * rather than the block. Left to the browser, a run full of those tall
   * blocks makes every one of them eat a wheel's worth of scrolling first, so
   * the conversation barely moves and the wheel reads as broken. The block
   * keeps its own scrollbar for reading it slowly.
   *
   * The choice holds for a whole burst of turns. The browser scrolls the
   * conversation smoothly on its own, and the content slides under the pointer
   * as it goes; switching to the manual scroll mid-burst because a block just
   * arrived under the pointer made the two fight, and the view snapped back or
   * stood still.
   */
  private onWheel(event: WheelEvent) {
    const dy =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? event.deltaY * 40
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? event.deltaY * this.transcript.clientHeight
          : event.deltaY;
    if (dy < 0) this.pinnedToBottom = false;
    const now = performance.now();
    const burstOver = now > this.wheelBurstUntil;
    if (burstOver) this.wheelSteersManually = this.innerScroller(event.target) !== null;
    this.wheelBurstUntil = now + WHEEL_BURST_MS;
    // A turn the browser will not let go of is already scrolling natively;
    // adding a manual scroll on top would move the view twice.
    if (this.wheelSteersManually && event.cancelable) {
      event.preventDefault();
      this.transcript.scrollTop += dy;
    }
    if (dy > 0 && this.isAtBottom()) this.pinnedToBottom = true;
    this.syncJumpButtons();
  }

  /** The scrollable block under the pointer, when there is one. */
  private innerScroller(target: EventTarget | null): HTMLElement | null {
    const el = target as HTMLElement | null;
    const found = el?.closest?.(".tool-body") as HTMLElement | null;
    if (!found) return null;
    // A block that happens to fit is not a scroller at all.
    return found.scrollHeight > found.clientHeight + 1 ? found : null;
  }

  /**
   * Open a reply's link in the system browser. The app window never navigates:
   * only web addresses leave, and everything else keeps default behavior.
   */
  private openLink(event: MouseEvent) {
    // A right-click belongs to the context menu; a middle click opens the
    // link the way it would in a browser.
    if (event.type === "auxclick" && event.button !== 1) return;
    const target = event.target as Element | null;
    const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? "";
    if (!/^https?:\/\//i.test(href)) return;
    event.preventDefault();
    void api.openExternal(href).catch(() => showToast("Could not open the link", true));
  }

  /**
   * Each shortcut is shown only when it can actually take you somewhere: the
   * pair stays out of the way on a conversation that fits on screen.
   */
  private syncJumpButtons() {
    const el = this.transcript;
    const scrollable = el.scrollHeight - el.clientHeight > 40;
    // Only write when a button actually changes state: assigning `hidden` while
    // the layout is already clean invalidates it for no reason, and this runs
    // on every scroll and every frame of a stream.
    const showTop = scrollable && el.scrollTop >= 80;
    const showJump = scrollable && !this.pinnedToBottom;
    if (this.topBtn.hidden === showTop) this.topBtn.hidden = !showTop;
    if (this.jumpBtn.hidden === showJump) this.jumpBtn.hidden = !showJump;
  }

  /**
   * Grow the composer with its content. Reading `scrollHeight` forces a layout,
   * so this runs at most once per frame and only writes when the height moved.
   */
  private autoGrow() {
    if (this.autoGrowFrame !== undefined) return;
    this.autoGrowFrame = window.requestAnimationFrame(() => {
      this.autoGrowFrame = undefined;
      const el = this.input;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
      // The menu follows whatever the box now holds, however it got there.
      this.syncSlashMenu();
      this.syncImproveButton();
    });
  }

  /**
   * Improve's look picker: one card per reference video (its picture, name
   * and a line on the look), and a quiet way to let the brief choose.
   */
  private buildLookPicker(): HTMLDivElement {
    const picker = document.createElement("div");
    picker.className = "look-picker";
    picker.hidden = true;
    picker.setAttribute("role", "dialog");
    picker.setAttribute("aria-label", "Choose a look for the video");
    // Clicks inside never take the caret out of the prompt.
    picker.addEventListener("mousedown", (event) => event.preventDefault());

    const head = stepHead(1, "Choose a look", "The AI builds your video in the style of the one you pick - its own words and product, never the reference's.");
    // v1: the templates on their original grounds; v2: the same templates on pure white.
    const versions = document.createElement("div");
    versions.className = "vs-segmented";
    versions.setAttribute("role", "radiogroup");
    versions.setAttribute("aria-label", "Template version");
    const versionButtons = ([["v1", "v1 templates", "The original grounds"], ["v2", "v2 template", "Pure white, every colour tuned to it"]] as const).map(([value, label, tip]) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "vs-segment";
      option.textContent = label;
      option.title = tip;
      option.setAttribute("role", "radio");
      option.dataset.version = value;
      option.addEventListener("click", () => {
        this.videoVersion = value;
        this.paintVersion(value);
      });
      return option;
    });
    this.paintVersion = (version) => {
      for (const option of versionButtons) {
        const on = option.dataset.version === version;
        option.classList.toggle("is-picked", on);
        option.setAttribute("aria-checked", String(on));
      }
    };
    versions.append(...versionButtons);
    head.appendChild(versions);

    const grid = document.createElement("div");
    grid.className = "look-grid";
    for (const look of VIDEO_LOOKS) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "look-card";
      card.title = look.blurb;
      const frame = document.createElement("div");
      frame.className = "look-thumb";
      const img = document.createElement("img");
      img.src = look.thumb;
      img.alt = "";
      img.loading = "lazy";
      frame.appendChild(img);
      const name = document.createElement("div");
      name.className = "look-name";
      name.textContent = look.name;
      const blurb = document.createElement("div");
      blurb.className = "look-blurb";
      blurb.textContent = look.blurb;
      card.append(frame, name, blurb);
      card.addEventListener("click", () => this.openVideoSteps(look));
      grid.appendChild(card);
    }

    const auto = document.createElement("button");
    auto.type = "button";
    auto.className = "look-auto";
    auto.textContent = "No preference - let the app choose a template";
    auto.addEventListener("click", () => this.openVideoSteps(null));

    const sendAsIs = document.createElement("button");
    sendAsIs.type = "button";
    sendAsIs.className = "look-auto";
    sendAsIs.textContent = "Send as is";
    sendAsIs.addEventListener("click", () => this.sendAsIs());
    const quiet = document.createElement("div");
    quiet.className = "video-steps-left";
    quiet.append(auto, sendAsIs);

    picker.append(head, grid, quiet);
    return picker;
  }

  /**
   * Improve's style picker for a website: one card per ready-made style (a
   * small drawing of a page in its colours and type, its name and a line on
   * it), and a quiet way to leave the design to the web-design skill.
   */
  private buildStylePicker(): HTMLDivElement {
    const picker = document.createElement("div");
    picker.className = "look-picker";
    picker.hidden = true;
    picker.setAttribute("role", "dialog");
    picker.setAttribute("aria-label", "Choose a style for the website");
    // Clicks inside never take the caret out of the prompt.
    picker.addEventListener("mousedown", (event) => event.preventDefault());

    const head = document.createElement("div");
    head.className = "look-picker-head";
    const title = document.createElement("div");
    title.className = "look-picker-title";
    title.textContent = "Choose a website style";
    const hint = document.createElement("div");
    hint.className = "look-picker-hint";
    hint.textContent = "The AI builds your site with this style's colours, fonts, icons and layout - all free resources, with your own words and content.";
    head.append(title, hint);

    const grid = document.createElement("div");
    grid.className = "look-grid";
    for (const style of SITE_STYLES) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "look-card";
      card.title = style.blurb;
      const name = document.createElement("div");
      name.className = "look-name";
      name.textContent = style.name;
      const blurb = document.createElement("div");
      blurb.className = "look-blurb";
      blurb.textContent = style.blurb;
      card.append(siteMock(style), name, blurb);
      card.addEventListener("click", () => this.applyStyle(style));
      grid.appendChild(card);
    }

    const auto = document.createElement("button");
    auto.type = "button";
    auto.className = "look-auto";
    auto.textContent = "No preference - let the AI choose the design";
    auto.addEventListener("click", () => this.applyStyle(null));

    picker.append(head, grid, auto);
    return picker;
  }

  private closeStylePicker() {
    if (!this.stylePicker) return;
    this.stylePicker.hidden = true;
    this.improveBtn.setAttribute("aria-expanded", "false");
  }

  /** Open one of Improve's pickers, or close it when it is already open. */
  private togglePicker(picker: HTMLDivElement) {
    const opening = picker.hidden;
    this.closeStylePicker();
    picker.hidden = !opening;
    this.improveBtn.setAttribute("aria-expanded", String(opening));
  }

  /**
   * Improve a task, or undo it. The improved text replaces the draft in the
   * box for the user to read and edit. Nothing is sent from here.
   */
  private toggleImprove() {
    // Mid-improve the button is the way out.
    if (this.improving) {
      this.cancelImprove();
      return;
    }
    const draft = this.input.value;
    if (this.improveUndo && draft === this.improveUndo.improved) {
      this.input.value = this.improveUndo.original;
      this.improveUndo = null;
    } else {
      if (!draft.trim() || isImproved(draft) || isTaskImproved(draft)) return;
      const kind = improveKind(draft);
      // A video's questions come with its Send, not from here.
      if (kind === null || kind === "video") return;
      // A website picks a style; anything else has nothing to pick, and its
      // details go straight in.
      if (kind === "web") this.togglePicker(this.stylePicker);
      else void this.runImprove(draft, kind, (text) => improveTaskPrompt(text, kind), "Task details added");
      return;
    }
    this.afterImprove();
  }

  /** Fill a website's details in, built to `style` (or to the skill's own choice). */
  private applyStyle(style: SiteStyle | null) {
    this.closeStylePicker();
    const draft = this.input.value;
    if (!draft.trim() || isTaskImproved(draft) || this.improving) return;
    void this.runImprove(
      draft,
      "web",
      (text) => improveTaskPrompt(text, "web", style ? siteStyleDetails(style) : []),
      style ? `"${style.name}" style added` : "Task details added"
    );
  }

  /**
   * Steps 2-4 of a video (shape and length, sound, what it shows), after the
   * look. They open on what the draft already says. No AI call: the questions
   * are fixed, and the prompt is written from the answers.
   */
  private openVideoSteps(look: VideoLook | null) {
    const hold = this.videoHold;
    if (!hold) return;
    this.lookPicker.hidden = true;
    const defaults = videoDefaults(hold.text);
    // Back to the look keeps steps 2-4 as answered: a review Edit on the look must not reset them.
    renderVideoSteps(hold.steps, { ...defaults, ...hold.choices, look, version: this.videoVersion ?? hold.choices?.version ?? defaults.version }, {
      onBack: (choices) => {
        hold.choices = choices;
        hold.steps.hidden = true;
        hold.steps.replaceChildren();
        this.lookPicker.hidden = false;
      },
      onFinish: (choices) => this.finishVideo(choices),
      onSendAsIs: () => this.sendAsIs(),
      pickMusic: () => api.pickFilePath(),
      pickMedia: () => api.pickFilePaths()
    });
    hold.steps.hidden = false;
  }

  /** The steps' answers into the prompt, and the film's run starts. */
  private finishVideo(choices: VideoChoices) {
    const hold = this.releaseVideoHold();
    // A film is made in Motion mode: the kit's instructions are in from the first step.
    if (hold) this.onSend?.(improveVideoPrompt(hold.text, choices), hold.attachments, "motion");
  }

  /** The ask goes to the AI as it is, with no details. */
  private sendAsIs() {
    const hold = this.releaseVideoHold();
    if (hold) this.onSend?.(hold.text, hold.attachments);
  }

  /** Put the video steps away: their card leaves the reply. */
  private releaseVideoHold() {
    const hold = this.videoHold;
    this.videoHold = null;
    this.lookPicker.hidden = true;
    hold?.card.remove();
    this.syncImproveButton();
    return hold;
  }

  /**
   * After a read-first turn (a video ask sent with VIDEO_READ_FIRST) ends, the
   * video steps open inside its reply: the look first, then shape and length,
   * sound, and what it shows. A stopped or failed turn opens nothing.
   */
  private offerVideoSteps() {
    if (this.running || this.videoHold) return;
    const reply = this.messages[this.messages.length - 1];
    const askIndex = this.messages.map((message) => message.role).lastIndexOf("user");
    const ask = this.messages[askIndex];
    const replyIsTheAnswer =
      reply?.role === "assistant" && askIndex >= 0 && this.messages.slice(askIndex + 1).every((message) => message.role !== "user");
    if (!replyIsTheAnswer || !reply.bodyEl || !isReadFirst(ask.text ?? "") || this.videoOffered.has(reply)) return;
    if (reply.endState?.kind === "stopped" || reply.endState?.kind === "failed") return;
    this.videoOffered.add(reply);
    const card = document.createElement("div");
    card.className = "video-ask";
    const steps = document.createElement("div");
    steps.className = "look-picker improve-ask";
    steps.hidden = true;
    steps.setAttribute("role", "group");
    steps.setAttribute("aria-label", "Video details");
    this.lookPicker.hidden = false;
    card.append(this.lookPicker, steps);
    // Under the reply's words, in its body column: the message row itself is a flex row.
    reply.bodyEl.appendChild(card);
    this.videoHold = { text: withoutReadFirst(ask.text ?? ""), attachments: ask.attachments ?? [], card, steps };
    // Each new ask starts on the version its words name (v1 unless they ask for white).
    this.videoVersion = null;
    this.paintVersion(videoDefaults(this.videoHold.text).version);
    this.syncImproveButton();
    this.scrollEnd();
  }

  /**
   * Improve's AI half. The chat's house model rewrites the sentence against the
   * open project - what is there, and what the page lacks - and `finish` adds
   * the checked details under it. While it works the box shimmers and stays
   * read-only; the result then types itself in. When no rewrite comes back (not
   * a house model, offline, too slow), the details go on the user's own words,
   * as Improve always did.
   *
   * The first pass may come back with questions instead (a new site with no
   * name, no content): the user answers in a small card and `answers` carries
   * them into the second pass, which never asks again. `answers` is null on the
   * first pass and "" when the user skipped the questions.
   */
  private async runImprove(
    draft: string,
    kind: string,
    finish: (text: string) => string,
    done: string,
    answers: string | null = null
  ) {
    this.closeImproveAsk();
    const source = answers ? `${draft.trim()}\n\nDetails from the user:\n${answers}` : draft;
    const run = ++this.improveRun;
    this.setImproving(true);
    const reply = await api
      .improvePrompt({
        draft: source,
        kind,
        project: this.projectFolder(),
        provider: HOUSE_PROVIDER,
        model: this.activeModel,
        ask: answers === null
      })
      .catch(() => null);
    // Stopped while it thought: the box is the user's again, and stays as it is.
    if (run !== this.improveRun) return;
    this.setImproving(false);
    // The box was read-only, but a restored draft or a cleared chat can still
    // change it underneath: never write over words that are not the draft.
    if (this.input.value !== draft) return;
    if (reply?.questions?.length) {
      this.showImproveAsk(reply.questions, draft, kind, finish, done);
      return;
    }
    const rewritten = reply?.text ?? null;
    const improved = finish(rewritten ?? source);
    await this.typeIn(improved);
    // Set only once the text is whole: a half-typed box is not the improved one.
    this.improveUndo = { original: draft, improved };
    showToast(
      rewritten
        ? `${done} and rewritten for this project - edit anything, then send`
        : `${done} to your own words (the AI rewrite was not available this time) - edit anything, then send`
    );
    this.afterImprove();
  }

  /** Stop an Improve under way: its answer, when it comes, is dropped. */
  private cancelImprove() {
    if (!this.improving) return;
    this.improveRun += 1;
    this.setImproving(false);
    showToast("Improve stopped - your words are as you left them");
    this.afterImprove();
  }

  private closeImproveAsk() {
    if (!this.improveAsk) return;
    this.improveAsk.hidden = true;
    this.improveAsk.replaceChildren();
  }

  /**
   * The questions card: each question with its likely answers as chips and a
   * field for the user's own. "Improve with these" runs the rewrite with the
   * answers; "Skip" runs it on the words as they are. Nothing is sent to the
   * model of the chat from here.
   */
  private showImproveAsk(
    questions: { q: string; options: string[] }[],
    draft: string,
    kind: string,
    finish: (text: string) => string,
    done: string
  ) {
    const card = this.improveAsk;
    card.replaceChildren();
    const head = document.createElement("div");
    head.className = "look-picker-head";
    const title = document.createElement("div");
    title.className = "look-picker-title";
    title.textContent = "A few details first";
    const hint = document.createElement("div");
    hint.className = "look-picker-hint";
    hint.textContent = "The AI never makes these up, so it asks. Pick or type an answer - leave any blank.";
    head.append(title, hint);
    card.appendChild(head);

    const fields: HTMLInputElement[] = [];
    questions.forEach((question, index) => {
      const row = document.createElement("div");
      row.className = "improve-ask-row";
      const label = document.createElement("label");
      label.className = "improve-ask-q";
      label.textContent = question.q;
      const field = document.createElement("input");
      field.type = "text";
      field.className = "improve-ask-input";
      field.placeholder = question.options.length ? "Or type your own" : "Type your answer";
      field.id = `improve-ask-${index}`;
      label.htmlFor = field.id;
      const chips = document.createElement("div");
      chips.className = "improve-ask-chips";
      for (const option of question.options) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "improve-ask-chip";
        chip.textContent = option;
        chip.addEventListener("click", () => {
          field.value = field.value === option ? "" : option;
          field.dispatchEvent(new Event("input"));
        });
        chips.appendChild(chip);
      }
      field.addEventListener("input", () => {
        for (const chip of chips.children) chip.classList.toggle("is-picked", chip.textContent === field.value);
      });
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          submit();
        }
      });
      fields.push(field);
      row.append(label, chips, field);
      card.appendChild(row);
    });

    const submit = () => {
      const answers = questions
        .map((question, index) => {
          const answer = fields[index].value.trim();
          return answer ? `- ${question.q} ${answer}` : "";
        })
        .filter(Boolean)
        .join("\n");
      void this.runImprove(this.input.value || draft, kind, finish, done, answers);
    };
    const actions = document.createElement("div");
    actions.className = "improve-ask-actions";
    const go = document.createElement("button");
    go.type = "button";
    go.className = "improve-ask-go";
    go.textContent = "Improve with these";
    go.addEventListener("click", submit);
    const skip = document.createElement("button");
    skip.type = "button";
    skip.className = "look-auto";
    skip.textContent = "Skip - improve it as it is";
    skip.addEventListener("click", () => void this.runImprove(this.input.value || draft, kind, finish, done, ""));
    actions.append(go, skip);
    card.appendChild(actions);
    card.hidden = false;
    fields[0]?.focus();
  }

  /** The box while Improve thinks: a light sweeping over the words, and a busy button. */
  private setImproving(on: boolean) {
    this.improving = on;
    this.composerBox.classList.toggle("is-improving", on);
    this.input.readOnly = on;
    // Not disabled: mid-improve a click on it (or Escape) stops it.
    this.improveBtn.classList.toggle("is-busy", on);
    if (on) this.improveBtn.title = "Stop improving (Esc)";
    this.improveBtn.setAttribute("aria-busy", String(on));
    if (on) (this.improveBtn.lastElementChild as HTMLElement).textContent = "Improving...";
    else this.syncImproveButton();
  }

  /** Write `text` into the box a few characters a frame, so the rewrite is seen arriving. */
  private typeIn(text: string): Promise<void> {
    if (!motionOn()) {
      this.input.value = text;
      return Promise.resolve();
    }
    const duration = Math.min(1100, Math.max(350, text.length * 3));
    const started = performance.now();
    this.composerBox.classList.add("is-typing-in");
    return new Promise((resolve) => {
      const step = () => {
        const share = Math.min((performance.now() - started) / duration, 1);
        this.input.value = text.slice(0, Math.ceil(text.length * share));
        this.input.scrollTop = this.input.scrollHeight;
        this.autoGrow();
        if (share < 1) {
          requestAnimationFrame(step);
          return;
        }
        this.composerBox.classList.remove("is-typing-in");
        resolve();
      };
      requestAnimationFrame(step);
    });
  }

  /**
   * "Make an ad" under a finished build: the promo request for what this chat
   * built, already improved with the checked video details, lands in the box
   * for the user to read and edit. Nothing is sent from here, and a draft the
   * user is writing is never replaced.
   */
  private draftAd() {
    if (this.input.value.trim()) {
      showToast("Send or clear your message first, then press Make an ad again");
      this.focusInput();
      return;
    }
    const ask =
      "Make a short promo video of what you just built in this chat. Show only features this project really has, the ones built here first, and take fresh pictures of it running.";
    this.improveUndo = null;
    this.input.value = improveVideoPrompt(ask);
    showToast("Ad request ready - edit anything, then send");
    this.afterImprove();
  }

  private afterImprove() {
    this.syncImproveButton();
    this.autoGrow();
    this.focusInput();
    this.input.setSelectionRange(this.input.value.length, this.input.value.length);
  }

  /** Shown for a task request (never a video one), or while an improve can still be undone. */
  private syncImproveButton() {
    // Mid-improve the button is a busy indicator, and the box is being typed in.
    if (this.improving || this.composerBox.classList.contains("is-typing-in")) return;
    const draft = this.input.value;
    // Edited after improving: the edit is the user's now, so there is no undo.
    if (this.improveUndo && draft !== this.improveUndo.improved) this.improveUndo = null;
    const undoable = this.improveUndo !== null;
    const kind = improveKind(draft);
    this.improveBtn.hidden =
      !undoable && (kind === null || kind === "video" || isImproved(draft) || isTaskImproved(draft));
    this.improveBtn.classList.toggle("is-undo", undoable);
    (this.improveBtn.lastElementChild as HTMLElement).textContent = undoable ? "Undo" : "Improve";
    this.improveBtn.title = undoable
      ? "Put your original prompt back"
      : kind === "web"
          ? "Improve this page: choose a ready-made style and add the details the work is checked against"
          : `Improve this ${TASK_NAMES[kind === null || kind === "video" ? "build" : kind]}: add the details the work is checked against`;
    if (this.improveBtn.hidden || undoable) this.closeStylePicker();
  }

  /**
   * The slash command a bare "/word" is heading for, or null when the box
   * holds anything past the command itself: a space means the words have
   * begun, and the menu's job is done.
   */
  private slashMatch(value: string): SlashCommand | null {
    return this.slashMatches(value)[0] ?? null;
  }

  /** Every command a bare "/word" could still become, in menu order. */
  private slashMatches(value: string): SlashCommand[] {
    const typed = value.toLowerCase();
    if (!/^\/[a-z0-9-]*$/.test(typed)) return [];
    return this.allSlashCommands().filter((command) => command.name.startsWith(typed));
  }

  private allSlashCommands(): SlashCommand[] {
    return [...SLASH_COMMANDS, ...this.boostCommands, ...this.customCommands, ...this.skillCommands];
  }

  /** /boost, offered only while the owner has boosts switched on (wallet_features). */
  private boostCommands: SlashCommand[] = [];

  setBoostCommand(on: boolean) {
    this.boostCommands = on ? [BOOST_COMMAND] : [];
    this.syncSlashMenu();
  }

  /** The user's own commands, offered as "/name" before their skills. */
  private customCommands: SlashCommand[] = [];

  setCustomCommands(commands: Array<{ name: string; description: string }>) {
    this.customCommands = commands.map((command) => ({
      name: `/${command.name}`,
      icon: "play",
      hint: command.description || "Your command"
    }));
    this.syncSlashMenu();
  }

  /** The user's skills, offered as "/name" in the composer's menu. */
  private skillCommands: SlashCommand[] = [];

  setSkillCommands(skills: Array<{ name: string; description: string }>) {
    this.skillCommands = skills.map((skill) => ({
      name: `/${skill.name}`,
      icon: "zap",
      hint: skill.description
    }));
    this.syncSlashMenu();
  }

  /** Paint the menu rows for what is typed so far. */
  private renderSlashMenu(matches: SlashCommand[]) {
    this.slashMenu.replaceChildren();
    for (const command of matches.slice(0, SLASH_MENU_ROWS)) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "slash-item";
      item.appendChild(icon(command.icon, 14));
      const name = document.createElement("span");
      name.className = "slash-name";
      name.textContent = command.name;
      const hint = document.createElement("span");
      hint.className = "slash-hint";
      hint.textContent = command.hint;
      hint.title = command.hint;
      item.appendChild(name);
      item.appendChild(hint);
      item.addEventListener("mousedown", (event) => {
        // Keep the caret in the composer: the click only fills it in.
        event.preventDefault();
        this.completeSlashCommand(command.name);
      });
      this.slashMenu.appendChild(item);
    }
  }

  /**
   * The command menu belongs on screen only while the box holds a bare
   * "/word" still heading for a command: a space means the objective has
   * begun, and the cue gets out of the way.
   */
  private syncSlashMenu() {
    const matches =
      this.commands && !this.chatSide && !this.bridgeSide && !this.slashDismissed ? this.slashMatches(this.input.value) : [];
    const show = matches.length > 0;
    if (show) {
      const key = matches.map((command) => command.name).join("|");
      if (this.slashMenu.dataset.shown !== key) {
        this.slashMenu.dataset.shown = key;
        this.renderSlashMenu(matches);
      }
    }
    if (this.slashMenu.hidden !== !show) this.slashMenu.hidden = !show;
  }

  /** Take the offered command into the box, ready for its words. */
  completeSlashCommand(name?: string) {
    const chosen = name ?? this.slashMatch(this.input.value)?.name;
    if (!chosen) return;
    this.input.value = `${chosen} `;
    this.slashDismissed = false;
    this.syncSlashMenu();
    this.focusInput();
  }

  /**
   * Send what is in the box. A request to make a video is sent first for the
   * AI to read (VIDEO_READ_FIRST); the video steps (look, shape and length,
   * sound, what it shows) open inside its reply, and the film's run starts
   * with the answers.
   */
  private dispatch() {
    if (this.dictation.recording) {
      this.dictation.cancel();
    }
    const typed = this.input.value.trim();
    if (!typed && this.pending.length === 0 && this.pastes.length === 0) return;
    // Sending something else leaves the open video steps unanswered.
    this.releaseVideoHold();
    const opensSteps =
      !this.chatSide &&
      this.pastes.length === 0 &&
      !this.improving &&
      improveKind(typed) === "video" &&
      !isImproved(typed);
    const text = opensSteps ? typed : joinPasted(typed, this.pastes);
    const attachments = this.pending.slice();
    this.pending = [];
    this.pastes = [];
    this.input.value = "";
    this.autoGrow();
    this.renderTray();
    // Research is for this one message: it turns itself off once sent.
    const research = this.researching ? this.researchLength : undefined;
    const citationStyle = this.researching ? this.researchStyle : undefined;
    this.setResearch(false);
    this.onSend?.(opensSteps ? readFirstPrompt(text) : text, attachments, undefined, research, citationStyle);
  }

  private onPaste(event: ClipboardEvent) {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const files: File[] = [];
    for (const item of Array.from(clipboard.items ?? [])) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    // Some sources only expose the drop list, not the item list.
    for (const file of Array.from(clipboard.files ?? [])) {
      if (!files.some((f) => f.name === file.name && f.size === file.size)) files.push(file);
    }
    const plain = this.plainPaste;
    this.plainPaste = false;
    if (files.length === 0) {
      // Copying a file in Explorer puts its path on the clipboard, and that
      // reads as a folder listing in the box. The file is what was copied, so
      // it becomes an attachment with the player on it instead.
      const pasted = this.pastedMediaPath(clipboard);
      if (!pasted) {
        // A long paste would bury the box and the chat: it becomes a chip.
        const text = clipboard.getData("text/plain").replace(/\r\n/g, "\n");
        // Linux's webview hands a copied screenshot over as an empty paste:
        // the app reads the picture from the clipboard itself.
        if (!text) void this.pasteClipboardImage();
        if (!plain && (text.length >= PASTE_FOLD_CHARS || lineCount(text) >= PASTE_FOLD_LINES)) {
          event.preventDefault();
          this.pastes.push(text);
          this.renderTray();
          showToast("Long paste added as text - click it to edit it in the box");
        }
        return; // short plain text: let the textarea have it
      }
      event.preventDefault();
      void this.attachPastedPath(pasted);
      return;
    }
    event.preventDefault();
    void this.addPastedFiles(files);
  }

  /**
   * Files pasted from Explorer: their real paths come off the clipboard, so a
   * copied folder goes in as its path and a copied file is attached from disk.
   * Anything else (a screenshot, a picture copied in a browser) is bytes.
   */
  private async addPastedFiles(files: File[]) {
    const copied = await api.clipboardPaths().catch(() => []);
    if (copied.length > 0) {
      await this.placeDropped(copied);
      return;
    }
    await this.addFromFiles(files);
  }

  /** The path inside a paste, when what was copied was one media file. */
  private pastedMediaPath(clipboard: DataTransfer): string | null {
    const raw = (
      clipboard.getData("text/uri-list") ||
      clipboard.getData("text/plain") ||
      ""
    ).trim();
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (lines.length !== 1) return null;
    let path = lines[0].replace(/^file:\/{2,3}/i, "");
    try {
      path = decodeURIComponent(path);
    } catch {
      // Nothing was encoded; take the line as it came.
    }
    path = path.replace(/^"(.*)"$/, "$1");
    return PASTED_MEDIA_PATH.test(path) ? path : null;
  }

  /**
   * A pasted path is only the file if the file is really there and really is
   * media; when it is not, the words were what the user meant, so they land in
   * the box anyway.
   */
  private async attachPastedPath(path: string) {
    try {
      await api.allowMedia(path);
    } catch {
      this.insertText(path);
      return;
    }
    await this.attachPaths([path]);
  }

  /**
   * Words from the microphone, put in the box where the caret is. Live words
   * (`final` false) keep replacing the stretch they wrote last time, so the
   * box follows the speaker; the final pass settles that stretch for good.
   */
  private insertSpoken(text: string, final: boolean) {
    this.correctionFx?.clear();
    this.correctionFx = null;
    const spoken = this.spokenRange;
    const box = this.input.value;
    const stillOurs = spoken !== null && box.slice(spoken.start, spoken.start + spoken.text.length) === spoken.text;
    // The live words were sent or edited before the last pass landed: leave the box alone.
    if (final && spoken && !stillOurs) {
      this.spokenRange = null;
      return;
    }
    if (spoken && stillOurs) {
      this.input.value = box.slice(0, spoken.start) + box.slice(spoken.start + spoken.text.length);
      this.input.setSelectionRange(spoken.start, spoken.start);
    }
    const caret = this.input.selectionStart ?? this.input.value.length;
    const before = this.input.value.slice(0, caret);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const words = needsSpace ? ` ${text}` : text;
    this.insertText(words);
    this.spokenRange = final ? null : { start: caret, text: words };
    this.input.focus();

    if (final) {
      const settings = getDictationSettings();
      const rawTrimmed = text.trim();
      if (settings.smartPolish && rawTrimmed.split(/\s+/).filter(Boolean).length >= 3) {
        const gen = ++this.polishGen;
        const rangeStart = caret;
        const rawSlice = words;
        const leadingSpace = needsSpace ? " " : "";
        setPolishingState(this.composerBox, true);
        const contextHints = extractConversationHints(this.transcript);
        void polishCloudSpeech({
          text: rawTrimmed,
          customVocab: settings.customVocab,
          contextHints
        }).then((result) => {
          if (gen === this.polishGen) setPolishingState(this.composerBox, false);
          if (gen !== this.polishGen || !result.changed) return;
          const currentVal = this.input.value;
          if (currentVal.slice(rangeStart, rangeStart + rawSlice.length) !== rawSlice) return;
          const nextSlice = `${leadingSpace}${result.text}`;
          if (nextSlice === rawSlice) return;

          const prevSelEnd = this.input.selectionEnd ?? currentVal.length;
          const atEndOfSlice = prevSelEnd === rangeStart + rawSlice.length;
          this.input.value =
            currentVal.slice(0, rangeStart) +
            nextSlice +
            currentVal.slice(rangeStart + rawSlice.length);
          const nextCaret = atEndOfSlice
            ? rangeStart + nextSlice.length
            : Math.min(prevSelEnd, this.input.value.length);
          this.input.setSelectionRange(nextCaret, nextCaret);
          this.input.dispatchEvent(new Event("input"));

          this.correctionFx?.clear();
          this.correctionFx = showCorrectionEffect({
            composer: this.composerBox,
            field: this.field,
            input: this.input,
            rangeStart,
            oldSlice: rawSlice,
            newSlice: nextSlice,
            onUndo: () => {
              const cur = this.input.value;
              if (cur.slice(rangeStart, rangeStart + nextSlice.length) !== nextSlice) return;
              this.input.value =
                cur.slice(0, rangeStart) + rawSlice + cur.slice(rangeStart + nextSlice.length);
              const restoredEnd = rangeStart + rawSlice.length;
              this.input.setSelectionRange(restoredEnd, restoredEnd);
              this.input.dispatchEvent(new Event("input"));
              this.input.focus();
            }
          });
        });
      }
    }
  }

  /** Put words back in the box when a paste turned out not to be a file. */
  private insertText(text: string) {
    const start = this.input.selectionStart ?? this.input.value.length;
    const end = this.input.selectionEnd ?? start;
    const before = this.input.value.slice(0, start);
    const after = this.input.value.slice(end);
    this.input.value = `${before}${text}${after}`;
    const caret = start + text.length;
    this.input.setSelectionRange(caret, caret);
    this.input.dispatchEvent(new Event("input"));
  }

  /** A picture the paste did not carry, read from the clipboard by the app. */
  private async pasteClipboardImage() {
    try {
      const info = await api.pasteClipboardImage();
      if (!info) return;
      this.stage([info]);
      this.input.focus();
    } catch (error) {
      showToast(`Could not paste the picture: ${error}`, true);
    }
  }

  /** Store pasted bytes, then stage them in the composer. */
  private async addFromFiles(files: File[]) {
    const paths = files
      .map((file) => (file as File & { path?: string }).path)
      .filter((path): path is string => Boolean(path));
    if (paths.length === files.length && paths.length > 0) {
      await this.attachPaths(paths);
      return;
    }
    // Windows: the app can tell where each one really is, folders included.
    const found = files.length > 0 ? await droppedPaths(files) : null;
    if (found && found.length === files.length) {
      await this.placeDropped(found);
      return;
    }
    const oversized = files.find((file) => file.size > DROP_BYTES_LIMIT);
    if (oversized) {
      showToast(
        `${oversized.name || "That file"} is too large to add this way - use the paperclip button`,
        true
      );
      return;
    }
    for (const file of files) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const info = await api.saveAttachment(pasteName(file), bytesToBase64(bytes));
        this.stage([info]);
      } catch (error) {
        const name = file.name || "that file";
        showToast(
          isFolderReadError(error)
            ? `${name} is a folder - type or paste its path to share it`
            : `Could not attach ${name}: ${error}`,
          true
        );
      }
    }
    if (files.length > 0) this.input.focus();
  }

  /** Attach the dropped files from disk; put each folder's path in the message. */
  private async placeDropped(items: DroppedItem[]) {
    const { files, folders } = routeDropped(items);
    if (folders.length > 0) {
      const caret = this.input.selectionStart ?? this.input.value.length;
      const before = this.input.value.slice(0, caret);
      const space = before.length > 0 && !/\s$/.test(before) ? " " : "";
      this.insertText(`${space}${folderWords(folders)} `);
      showToast(folders.length === 1 ? "Added the folder's path to your message" : "Added the folders' paths to your message");
    }
    if (files.length > 0) await this.attachPaths(files);
    this.input.focus();
  }

  /** The composer's attach button: one native multi-select dialog. */
  private async pickFiles() {
    try {
      const items = await api.pickFiles();
      if (items.length === 0) return;
      this.stage(items);
      this.input.focus();
    } catch (error) {
      showToast(`Could not attach files: ${error}`, true);
    }
  }

  /** Stage files that already exist on disk (drag and drop). */
  async attachPaths(paths: string[]) {
    if (paths.length === 0) return;
    try {
      const items = await api.attachFiles(paths);
      this.stage(items);
      showToast(
        items.length === 1 ? `Attached ${items[0].name}` : `Attached ${items.length} files`
      );
    } catch (error) {
      showToast(`Could not attach: ${error}`, true);
    }
  }

  /**
   * Add attachments without ever staging the same file twice, which keeps a
   * drop that arrives over both channels from doubling up.
   */
  private stage(items: AttachmentInfo[]) {
    for (const info of items) {
      const already = this.pending.some(
        (item) => item.name === info.name && item.size === info.size
      );
      if (!already) this.pending.push(info);
    }
    this.renderTray();
  }

  /**
   * Drop handling for the case where the drop reaches the page as a DOM event
   * rather than a Tauri drag-drop event. The bytes are stored through the same
   * command the clipboard uses, so the result is identical.
   */
  private installDropFallback() {
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    this.node.addEventListener("dragover", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      this.dropOverlay.hidden = false;
    });
    this.node.addEventListener("dragleave", (event) => {
      if (event.relatedTarget && this.node.contains(event.relatedTarget as Node)) return;
      this.dropOverlay.hidden = true;
    });
    this.node.addEventListener("drop", (event) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      this.dropOverlay.hidden = true;
      if (files.length === 0) return;
      event.preventDefault();
      // Real paths first (folders included), then the bytes: addFromFiles
      // tries both, the same way a paste does.
      void this.addFromFiles(files);
    });
  }

  /**
   * One attachment: thumbnail or kind icon, name, size, and a remove button
   * when it is still staged. Thumbnails get the same click-to-enlarge and
   * Copy/Save Image As actions as agent screenshots. A staged video is a chip
   * of the same size (a click plays it); in the sent bubble it is the player.
   */
  private chip(info: AttachmentInfo, onRemove?: () => void): HTMLElement {
    if (info.kind === "video") {
      const build = onRemove ? videoChip : videoCard;
      return build({
        path: info.path,
        name: info.name,
        sizeText: formatSize(info.size),
        onRemove: onRemove ?? null
      });
    }
    const chip = document.createElement("div");
    chip.className = `attach-chip kind-${info.kind}`;
    chip.title = `${info.path}\n${formatSize(info.size)}`;
    if (info.previewDataUrl) {
      const img = document.createElement("img");
      img.className = "attach-thumb";
      img.src = info.previewDataUrl;
      img.alt = info.name;
      attachImageActions(img, info.path);
      chip.appendChild(img);
    } else {
      const box = document.createElement("span");
      box.className = "attach-icon";
      box.appendChild(icon(iconForKind(info.kind), 15));
      chip.appendChild(box);
    }
    const meta = document.createElement("span");
    meta.className = "attach-meta";
    const name = document.createElement("span");
    name.className = "attach-name";
    name.textContent = info.name;
    const size = document.createElement("span");
    size.className = "attach-size";
    size.textContent = formatSize(info.size);
    meta.appendChild(name);
    meta.appendChild(size);
    chip.appendChild(meta);
    if (onRemove) {
      const remove = document.createElement("button");
      remove.className = "attach-remove";
      remove.type = "button";
      remove.title = "Remove";
      remove.appendChild(icon("x", 12));
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        onRemove();
      });
      chip.appendChild(remove);
    }
    return chip;
  }

  /** Redraw the staged-attachment strip above the prompt. */
  private renderTray() {
    releaseClips(this.tray);
    this.tray.innerHTML = "";
    this.tray.hidden = this.pending.length === 0 && this.pastes.length === 0;
    for (const [index, paste] of this.pastes.entries()) {
      const chip = this.pasteChip(paste, () => {
        this.pastes.splice(index, 1);
        this.renderTray();
      });
      // Clicking the chip puts the words back in the box, for editing.
      chip.title = "Click to put it back in the message box";
      chip.addEventListener("click", () => {
        this.pastes.splice(index, 1);
        this.renderTray();
        this.insertText(paste);
        this.input.focus();
      });
      this.tray.appendChild(chip);
    }
    for (const [index, info] of this.pending.entries()) {
      this.tray.appendChild(
        this.chip(info, () => {
          this.pending.splice(index, 1);
          this.renderTray();
        })
      );
    }
  }

  /** A "Pasted text" chip: its first words, its size, and remove when staged. */
  private pasteChip(paste: string, onRemove?: () => void): HTMLElement {
    const chip = document.createElement("div");
    chip.className = "attach-chip paste-chip";
    const box = document.createElement("span");
    box.className = "attach-icon";
    box.appendChild(icon("file", 15));
    chip.appendChild(box);
    const meta = document.createElement("span");
    meta.className = "attach-meta";
    const name = document.createElement("span");
    name.className = "attach-name";
    name.textContent = paste.trim().split("\n")[0].slice(0, 60) || "Pasted text";
    const size = document.createElement("span");
    size.className = "attach-size";
    size.textContent = `Pasted text · ${pasteSize(paste)}`;
    meta.appendChild(name);
    meta.appendChild(size);
    chip.appendChild(meta);
    if (onRemove) {
      const remove = document.createElement("button");
      remove.className = "attach-remove";
      remove.type = "button";
      remove.title = "Remove";
      remove.appendChild(icon("x", 12));
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        onRemove();
      });
      chip.appendChild(remove);
    }
    return chip;
  }

  /** A sent paste: the chip, which opens the full text under it. */
  private renderSentPaste(parent: HTMLElement, paste: string) {
    const wrap = document.createElement("div");
    wrap.className = "paste-sent";
    const chip = this.pasteChip(paste);
    chip.title = "Show the pasted text";
    const body = document.createElement("div");
    body.className = "paste-body";
    body.textContent = paste;
    body.hidden = true;
    chip.addEventListener("click", () => {
      body.hidden = !body.hidden;
      chip.classList.toggle("open", !body.hidden);
      chip.title = body.hidden ? "Show the pasted text" : "Hide the pasted text";
    });
    wrap.appendChild(chip);
    wrap.appendChild(body);
    parent.appendChild(wrap);
  }

  /**
   * A sent message's attachments: pictures and videos come back as a row of
   * their own (placed above the bubble), other files go into the bubble as
   * chips. Returns the picture/video row, or null when there is none.
   */
  private renderMessageAttachments(
    parent: HTMLElement,
    attachments: AttachmentInfo[]
  ): HTMLElement | null {
    const media = document.createElement("div");
    media.className = "msg-media";
    const pictures = attachments.filter((info) => info.kind === "image").length;
    media.classList.toggle("several", pictures > 1);
    const row = document.createElement("div");
    row.className = "msg-attachments";
    for (const info of attachments) {
      if (info.kind === "image") {
        media.appendChild(this.sentPicture(info));
        continue;
      }
      if (info.kind === "video") {
        media.appendChild(this.chip(info));
        continue;
      }
      row.appendChild(this.chip(info));
    }
    if (row.childElementCount > 0) parent.appendChild(row);
    return media.childElementCount > 0 ? media : null;
  }

  /** A sent picture as itself: a rounded tile, click to enlarge, right-click to copy or save. */
  private sentPicture(info: AttachmentInfo): HTMLElement {
    const tile = document.createElement("div");
    tile.className = "msg-picture";
    tile.title = info.name;
    const img = document.createElement("img");
    img.alt = info.name;
    img.decoding = "async";
    attachImageActions(img, info.path);
    tile.appendChild(img);
    if (info.previewDataUrl) {
      img.src = info.previewDataUrl;
    } else {
      // Restored threads store only the path; fetch the picture lazily.
      tile.classList.add("loading");
      api
        .imageDataUrl(info.path)
        .then((url) => {
          img.src = url;
          tile.classList.remove("loading");
        })
        .catch(() => {
          tile.classList.remove("loading");
          tile.replaceChildren(this.chip(info));
          tile.classList.add("missing");
        });
    }
    return tile;
  }

  focusInput() {
    this.input.focus();
  }

  /** Begin hold-to-talk dictation into this chat's composer (from global hotkey). */
  startHotkeyDictation() {
    this.focusInput();
    this.mic?.keyHold();
    this.dictation.start((text, final) => this.insertSpoken(text, final), { hold: true });
  }

  /** Toggle hands-free dictation on/off (Ctrl+M). */
  toggleDictation() {
    if (this.dictation.recording) {
      this.dictation.stop();
      return;
    }
    this.focusInput();
    this.dictation.start((text, final) => this.insertSpoken(text, final), { hold: false });
  }

  /** End an active hotkey dictation take and settle its words. */
  stopHotkeyDictation() {
    this.dictation.stop();
  }

  /** Cancel an active hotkey dictation take. */
  cancelHotkeyDictation() {
    this.dictation.cancel();
  }

  /** Host a control (the model picker) inside the composer strip. */
  mountControls(node: HTMLElement) {
    this.controlsSlot.appendChild(node);
  }

  /** Host a control (the Connectors button) first on the line under the message box. */
  mountStatus(node: HTMLElement) {
    this.meter.node.prepend(node);
  }

  /** Model switched between calls: same fill, a different window size. */
  setContextLimit(model: string) {
    this.meter.setLimit(contextWindowTokens(model));
  }

  /** The meters as the chat saves them, so they come back on reopening. */
  tokenMeterSnapshot(): TokenMeterState {
    return this.meter.snapshot();
  }

  /** A history-size estimate for a chat with no context reading yet. */
  estimateContext(tokens: number) {
    this.meter.setEstimate(tokens);
  }

  /** A reopened chat's meters, read against the window of `model`. */
  restoreTokenMeter(state: TokenMeterState | undefined, model: string) {
    this.meter.restore(state, contextWindowTokens(model));
  }

  /** Repaint the token meter when visibility settings (e.g. tok/s speed) change. */
  refreshTokenMeter() {
    this.meter.refreshUsage();
  }

  setRunning(running: boolean) {
    if (running && !this.running) {
      const open = this.messages.slice().reverse().find(
        (message) => message.role === "assistant" && message.streaming
      );
      this.runStyle = open?.runLook
        ? {
            runLook: open.runLook,
            runMax: open.runMax === true,
            runAstra: open.runAstra === true,
            runAnthropic: open.runAnthropic === true,
            runLean: open.runLean === true,
            runArgon: open.runArgon === true
          }
        : this.selectedRunStyle();
    } else if (!running) {
      this.runStyle = null;
    }
    // A run that starts takes the suggestion with it.
    if (running) this.clearSuggestion();    this.running = running;
    const runEnded = this.brain.isWorking && !running;
    this.brain.setWorking(running);
    if (runEnded) {
      brainRunEnded(this.projectFolder(), this.brainEdits);
      this.brainEdits = false;
    }
    this.sendBtn.hidden = running;
    this.stopBtn.hidden = !running;
    this.input.disabled = false;
    if (!running) this.setStopping(false);
    // The run's closing event marks the reply after this call (main.ts), so the
    // video steps look at it a tick later.
    if (!running) window.setTimeout(() => this.offerVideoSteps(), 0);
  }

  /**
   * Show a guess at the next message in an empty box. Nothing shows while a
   * run is going, while text or a file is ready to send, or for a blank guess.
   */
  showSuggestion(text: string) {
    const clean = text.trim();
    if (!clean || this.running || this.input.value !== "" || !this.tray.hidden) return;
    this.suggestion = clean;
    this.ghostText.textContent = clean;
    this.ghost.hidden = false;
    this.input.placeholder = "";
  }

  /** Put the suggestion away and bring the normal placeholder back. */
  clearSuggestion() {
    this.clearChoices();
    this.heldSuggestion = null;
    this.hideGhost();
  }

  /** Take the guess out of the box, leaving the suggested answers alone. */
  private hideGhost() {
    if (this.suggestion === null) return;
    this.suggestion = null;
    this.ghost.hidden = true;
    this.ghostText.textContent = "";
    this.syncPlaceholder();
  }

  /**
   * The last reply ended on a question: up to three likely answers, as
   * buttons on a card under that reply, in the conversation itself. A click
   * sends that answer as the person's own message, and Ctrl+Enter in an empty box sends the first. A new
   * run, Esc or the close button put them away for good; typing does not.
   * Nothing is ever sent by itself.
   */
  showReplyChoices(options: string[], question = "") {
    const picks = options.map((option) => option.trim()).filter(Boolean).slice(0, 3);
    if (picks.length === 0 || this.running) return;
    this.clearSuggestion();
    const slot = document.createElement("div");
    slot.className = "reply-choices";
    const card = document.createElement("div");
    card.className = "reply-choices-card";
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", question || "Suggested replies");
    const head = document.createElement("div");
    head.className = "reply-choices-head";
    const title = document.createElement("p");
    title.className = "reply-choices-question";
    title.textContent = question || "Suggested replies";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "reply-choices-close";
    close.title = "Hide suggestions (Esc)";
    close.setAttribute("aria-label", "Hide suggestions");
    close.append(icon("x", 12));
    close.addEventListener("click", () => {
      this.clearChoices();
      this.focusInput();
    });
    head.append(title, close);
    const list = document.createElement("div");
    list.className = "reply-choices-list";
    picks.forEach((text, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = index === 0 ? "reply-choice reply-choice-first" : "reply-choice";
      button.dataset["text"] = text;
      const label = document.createElement("span");
      label.textContent = text;
      button.append(label);
      if (index === 0) {
        // The helper puts the answer it would recommend first; a lone answer
        // has nothing to be recommended over.
        if (picks.length > 1) {
          const tag = document.createElement("span");
          tag.className = "reply-choice-tag";
          tag.textContent = "Recommended";
          button.append(tag);
        }
        const key = document.createElement("kbd");
        // The key handler takes Cmd or Ctrl; a Mac shows the Cmd key it expects.
        const combo = IS_MAC ? "Cmd+Enter" : "Ctrl+Enter";
        key.textContent = IS_MAC ? "⌘ ⏎" : "Ctrl ⏎";
        button.append(key);
        button.title = picks.length > 1 ? `Recommended - send this reply (${combo})` : `Send this reply (${combo})`;
      } else {
        button.title = "Send this reply";
      }
      button.addEventListener("click", () => this.sendChoice(text));
      list.append(button);
    });
    card.append(head, list);
    slot.append(card);
    this.choices = slot;
    // Part of the reply that asked: right under its words, above its hover
    // line (time, copy, redo...), so nothing sits between question and card.
    const asker = [...this.messages].reverse().find((m) => m.role === "assistant" && m.bodyEl);
    if (asker?.bodyEl) asker.bodyEl.insertBefore(slot, asker.actionsEl?.parentElement === asker.bodyEl ? asker.actionsEl : null);
    else this.transcript.append(slot);
    this.scrollEnd();
  }

  /** Put the suggested answers away. */
  clearChoices() {
    this.choices?.remove();
    this.choices = null;
  }

  /** Send a suggested answer as the person's own message; a draft in the box stays there. */
  private sendChoice(text: string) {
    if (this.running) return;
    this.clearChoices();
    const draft = { value: this.input.value, pending: this.pending, pastes: this.pastes };
    this.pending = [];
    this.pastes = [];
    this.input.value = text;
    this.dispatch();
    this.input.value = draft.value;
    this.pending = draft.pending;
    this.pastes = draft.pastes;
    this.renderTray();
    this.syncImproveButton();
    this.autoGrow();
  }

  /** Hide the suggestion while the person types, keeping it for an empty box. */
  private holdSuggestion() {
    const held = this.suggestion;
    if (held === null) return;
    this.hideGhost();
    this.heldSuggestion = held;
  }

  /** The box is empty again: show the suggestion typing set aside. */
  private restoreSuggestion() {
    const held = this.heldSuggestion;
    this.heldSuggestion = null;
    if (held !== null) this.showSuggestion(held);
  }

  /** Put the suggestion in the box, to read, edit or send. */
  acceptSuggestion(): boolean {
    if (this.suggestion === null) return false;
    const text = this.suggestion;
    this.clearSuggestion();
    this.input.value = text;
    this.autoGrow();
    this.focusInput();
    this.input.setSelectionRange(text.length, text.length);
    return true;
  }

  /** Signed out: typing still works, but the hint says what unlocks the AI. */
  setAuthGate(locked: boolean) {
    if (this.authLocked === locked) return;
    this.authLocked = locked;
    this.syncPlaceholder();
  }

  /**
   * The free month is over: the composer stays usable so nothing typed is
   * lost, but the hint says why the send will not go through - or, while
   * Haiku 5.5 is free on the account, which model still goes.
   */
  setTrialGate(ended: boolean, freeHaiku = false) {
    if (this.trialEnded === ended && this.trialFreeHaiku === freeHaiku) return;
    this.trialEnded = ended;
    this.trialFreeHaiku = freeHaiku;
    this.syncPlaceholder();
  }

  /**
   * Ultra mode's friendlier transcript: picture marks and helpers in plain
   * words. A view flag, so it applies to whatever renders next.
   */
  setUltra(on: boolean) {
    this.ultra = on;
    this.node.classList.toggle("ultra", on);
  }

  /**
   * Fast mode's transcript view: nothing folds while the run is live, so the
   * step narration and each tool row stay where they happened; settled, the
   * whole trail folds into one "Thought for Xs" row over the closing answer.
   */
  setFast(on: boolean) {
    this.fast = on;
  }

  /**
   * Agentic mode's transcript view: the delegated run is the message, so
   * nothing folds while it is live - the helper card, each tool row and the
   * step notes stay where they happened - and the whole trail folds into one
   * "Thought for Xs" row the moment the reply settles.
   */
  setAgentic(on: boolean) {
    this.agentic = on;
  }

  /**
   * The model this chat's next message runs with. The house model wears its own
   * light while it works - see the Astra rules in the stylesheet - and a house
   * name credited to OpenAI wears the mint sheet and its motion. These root
   * classes describe the next pick; each reply snapshots its own look at start
   * so a picker change cannot alter tool work already in progress.
   */
  /** The chat's own project folder, where its pictures' and links' relative paths are read. */
  private projectFolder: () => string | null = () => null;

  setProjectFolder(folder: () => string | null) {
    this.projectFolder = folder;
    setPathFolder(this.node, folder);
  }

  setActiveModel(provider: string, model: string) {
    // GPT-6 Sol wears everything Astra wears (models.ts `isAstraFamily`).
    this.astra = provider === HOUSE_PROVIDER && isAstraFamily(model);
    this.activeProvider = provider;
    this.activeModel = model;
    this.syncMeasuredSpeed();
    this.openaiHouse = isOpenAIModel(model);
    this.node.classList.toggle("astra", this.astra);
    this.node.classList.toggle("openai-house", this.openaiHouse);
    this.syncLean();
    this.syncMax();
  }

  /**
   * The reasoning effort the next run uses. The view only listens for one pick:
   * the house model at its top tier. Nothing is sent from here - the run reads
   * the level itself.
   */
  setEffort(level: string) {
    this.effort = level;
    this.syncLean();
    this.syncMax();
  }

  /**
   * Fusion on the next run. Fusion sets the depth per task, so the stored
   * effort is not what the run will use - which is why the MAX badge comes off
   * while it is on. Pushed from the same places that push the model and effort.
   */
  setFusion(on: boolean) {
    this.fusion = on;
    this.syncMax();
  }

  /**
   * Max power: any house name at its top effort (Max, or Astra's Ultra). The
   * run works longer and harder, and its trail shows it - see max-motion.ts
   * and the per-reply `[data-run-max]` rules in the stylesheet.
   */
  private get maxPower(): boolean {
    // A Chat run sets its own depth and is never Max, whatever the Code side stored.
    if (this.chatSide) return false;
    // Fusion decides the depth itself, so the stored Max is not what the run
    // will use and the badge would be a claim the run does not keep.
    if (this.fusion && sellsFusion(this.activeModel)) return false;
    return isHouseAlias(this.activeModel) && wireEffort(this.effort) === "max";
  }

  private syncMax() {
    this.node.classList.toggle("max-power", this.maxPower);
  }

  /** A row born while the reply streams lands at Max; history appears still. */
  private land(message: ChatMessageView, el: HTMLElement) {
    if (message.runMax && message.streaming) landRow(el);
    if (message.runLook === "star" && message.streaming) starLand(el);
  }

  /**
   * The look a new reply wears: FABLE's Constellation (orange, its own star
   * mark) for a name labelled FABLE, mint for a name credited to OpenAI, paper
   * for everything else.
   */
  private pickedLook(): "mint" | "paper" | "star" {
    if (isFableModel(this.activeModel)) return "star";
    return this.openaiHouse ? "mint" : "paper";
  }

  /** Lean work: the house model at its top effort, whatever the mode. */
  private get lean(): boolean {
    return this.astra && this.effort === ASTRA_TOP_EFFORT;
  }

  private selectedRunStyle(): RunStyle {
    return {
      runLook: this.pickedLook(),
      runMax: this.maxPower,
      runAstra: this.astra,
      runAnthropic: isAnthropicModel(this.activeModel),
      runArgon: this.activeModel === ARGON_MODEL,
      runLean: this.lean
    };
  }

  /**
   * The picker keeps its lean flag for the next run. Existing replies keep
   * their own runLean stamp while their step-note positions stay up to date.
   */
  private syncLean() {
    const on = this.lean;
    if (on === this.node.classList.contains("lean")) return;
    this.node.classList.toggle("lean", on);
    for (const message of this.messages) this.markStepNotes(message);
  }

  /**
   * The goal bar: what this chat is working toward across turns, its state, and
   * the controls for it. Null shows the armed invitation instead, or hides the
   * bar when that is off too.
   */
  setGoal(goal: GoalView | null) {
    const changed = (goal?.text ?? "") !== this.goalText;
    this.goalText = goal?.text ?? "";
    if (!goal) {
      this.syncArmedGoalBar();
      return;
    }
    // A goal in force is not waiting to be armed any more.
    this.goalArmed = false;
    const done = goal.status === "done";
    const paused = goal.status === "paused";
    this.goalBar.classList.remove("armed");
    this.goalBar.classList.toggle("paused", paused);
    this.goalBar.classList.toggle("done", done);
    this.goalChip.textContent = done ? "Done ✓" : paused ? "Paused" : "Goal";
    this.goalTextEl.textContent = goal.text;
    this.goalTextEl.title = goal.text;
    this.goalPauseBtn.hidden = done || paused;
    this.goalPlayBtn.hidden = done || !paused;
    this.goalEditBtn.hidden = done;
    this.goalNewBtn.hidden = false;
    this.goalBar.hidden = false;
    if (changed) this.shineGoalBar();
  }

  /**
   * Ultra works from a goal by default: an armed chat offers the objective bar
   * to whoever types next, so the first message becomes the goal. Clearing the
   * bar, or leaving Ultra, puts the invitation away.
   */
  setGoalArmed(on: boolean) {
    if (this.goalArmed === on) return;
    this.goalArmed = on;
    this.syncArmedGoalBar();
    // Arriving is an event: the bar takes its one pass of light.
    if (on) this.shineGoalBar();
  }

  /**
   * The bar with no goal yet: the standing invitation, with Clear as the only
   * control the reader needs.
   */
  private syncArmedGoalBar() {
    if (this.goalText) return;
    this.goalBar.hidden = !this.goalArmed;
    if (!this.goalArmed) return;
    this.goalBar.classList.remove("paused", "done");
    this.goalBar.classList.add("armed");
    this.goalChip.textContent = "Goal";
    this.goalTextEl.textContent = "The next message becomes the goal";
    this.goalTextEl.title = "";
    this.goalPauseBtn.hidden = true;
    this.goalPlayBtn.hidden = true;
    this.goalEditBtn.hidden = true;
    this.goalNewBtn.hidden = true;
  }

  /**
   * One pass of light across the goal bar the moment a goal arrives, so typing
   * /goal lands as an event; once the light is gone the bar holds still like
   * everything else that is only being read.
   */
  private shineGoalBar() {
    this.goalBar.classList.remove("shining");
    // Restart the sweep even when the class was only just taken off.
    void this.goalBar.offsetWidth;
    this.goalBar.classList.add("shining");
    if (this.goalShineTimer !== undefined) window.clearTimeout(this.goalShineTimer);
    this.goalShineTimer = window.setTimeout(() => {
      this.goalShineTimer = undefined;
      this.goalBar.classList.remove("shining");
    }, 1500);
  }

  /**
   * A bare "/goal" lands back in the composer, so the command is visible in the
   * box with the caret waiting for its words instead of leaving only a toast.
   */
  beginGoalCommand() {
    this.input.value = "/goal ";
    this.slashDismissed = false;
    this.syncSlashMenu();
    this.focusInput();
  }

  /** Editing a goal reuses the composer: it becomes a fresh /goal line. */
  private beginGoalEdit() {
    if (!this.goalText) return;
    if (this.input.value.trim()) {
      showToast("Clear the draft in the box first, then edit the goal");
      this.focusInput();
      return;
    }
    this.input.value = `/goal ${this.goalText}`;
    this.autoGrow();
    this.focusInput();
    const end = this.input.value.length;
    this.input.setSelectionRange(end, end);
  }

  /**
   * The reply is over: "done" when it declared the goal achieved, "blocked"
   * when it waits on the person, null otherwise. The line is trimmed from what
   * is shown and stored, so it never leaks into the transcript; the host flips
   * the goal to Done, or holds its next turn. Called before the reply is closed
   * and its summary appended.
   */
  consumeGoalMark(): GoalMark | null {
    const message = this.messages[this.messages.length - 1];
    if (!message || message.role !== "assistant") return null;
    this.trimGoalMarker(message);
    return message.goalMark ?? null;
  }

  /**
   * Trim the goal's done line off the last stretch of words if it ends with
   * one - from the screen and the stored text alike. A line passed through in
   * the middle of a run is trimmed the moment the next thing lands, but it
   * still counts as the model saying the objective is met.
   */
  private trimGoalMarker(message: ChatMessageView): boolean {
    if (message.role !== "assistant") return false;
    const segments = message.segments ?? [];
    // Any stretch of words may hold it: the report the app appends can be a
    // stretch of its own after the model's last words.
    // The latest line wins: a reply that was blocked and then got through ends done.
    let found: GoalMark | null = null;
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      const segment = segments[index];
      if (segment.kind !== "text" || !segment.text.trim()) continue;
      const trimmed = withoutGoalMarker(segment.text);
      if (trimmed === null) continue;
      segment.text = trimmed.text;
      if (segment.el) this.paintReply(segment);
      found = trimmed.mark;
      break;
    }
    const plain = withoutGoalMarker(message.text);
    if (plain !== null) {
      message.text = plain.text;
      found = found ?? plain.mark;
    }
    if (found) message.goalMark = found;
    return found !== null;
  }

  private syncPlaceholder() {
    // A suggestion stands where the placeholder would; the two never overlap.
    if (this.suggestion !== null) {
      this.input.placeholder = "";
      return;
    }
    this.input.placeholder = this.authLocked
      ? this.chatSide
        ? "Log in to start chatting - your AI usage lives in your account"
        : "Log in to start building - your AI usage lives in your account"
      : this.trialEnded && this.trialFreeHaiku
        ? "Haiku 5.5 is free for you - other models need a plan"
        : this.trialEnded
          ? "Your free month has ended - choose a plan to keep building"
          : this.chatSide
            ? this.researching
              ? "What is your report about?"
              : "Ask HORMACHUELOS anything..."
            : this.basePlaceholder;
  }

  /** Drop the sign-in marker once the account is in; the welcome comes back. */
  dismissAuthNotice() {
    const remaining = this.messages.filter((message) => message.notice?.kind !== "auth");
    if (remaining.length === this.messages.length) return;
    for (const message of this.messages) {
      if (message.notice?.kind === "auth") message.el?.remove();
    }
    this.messages = remaining;
    this.syncWelcome();
  }

  /**
   * Stop was pressed and the run is winding down. Sending is already blocked
   * while running; this only makes the wait visible on the button itself.
   */
  setStopping(stopping: boolean) {
    this.stopBtn.disabled = stopping;
    this.stopBtn.classList.toggle("stopping", stopping);
    this.stopBtn.title = stopping ? "Stopping..." : "Stop (Esc)";
  }

  /**
   * Stop the run, exactly as a click on Stop does: the Esc key comes here too.
   * False when there is nothing to stop - no run, or a stop already on its
   * way - so the key knows the press was not used.
   */
  requestStop(): boolean {
    if (this.stopBtn.hidden || this.stopBtn.disabled) return false;
    // Stopped before the model has read the message: nothing was spent, so
    // the send is undone instead - the message leaves the chat and comes back
    // into the box, ready to fix and send again, rather than sitting there
    // with an empty reply under it.
    if (this.recallable) {
      this.recallSent();
      return true;
    }
    // Immediate feedback: dropping a run takes a moment, and a button that
    // still looks clickable during it reads as a dead click.
    this.setStopping(true);
    this.onStop?.();
    return true;
  }

  messagesSnapshot(): ChatMessageView[] {
    return this.messages;
  }

  /** Every file changed across all replies in this chat, folded into one entry per file. */
  changedFiles(): FileChange<ToolSegment>[] {
    const steps = this.messages.flatMap((message) => fileSteps(message.segments ?? []));
    return filesChanged(steps, this.projectFolder());
  }

  /** Plain, DOM-free view of the transcript for thread persistence. */
  snapshotForStorage(): ChatMessageView[] {
    const serializeTool = (segment: ToolSegment): any => ({
      kind: "tool",
      id: segment.id,
      name: segment.name,
      args: segment.args,
      status: segment.status,
      summary: segment.summary,
      detail: segment.detail,
      depth: segment.depth,
      parentId: segment.parentId,
      ...(segment.at ? { at: segment.at } : {}),
      ...(segment.endedAt ? { endedAt: segment.endedAt } : {}),
      ...(segment.stopped ? { stopped: true } : {})
      });
    // Limit notices and other system cards are live status, not history. The
    // compaction marker is the exception: it belongs to the transcript's past.
    const stored = this.messages.filter(
      (message) => message.role !== "system" || message.compaction
    );
    return stored.map((message) => ({
      role: message.role,
      text: message.text,
      startedMs: message.startedMs,
      endedMs: message.endedMs,
      sentMs: message.sentMs,
      research: message.research,
      citationStyle: message.citationStyle,
      endState: message.endState,
      runLook: message.runLook,
      runMax: message.runMax,
      runAstra: message.runAstra,
      runAnthropic: message.runAnthropic,
      runLean: message.runLean,
      runArgon: message.runArgon,
      runFused: message.runFused,
      runModel: message.runModel,
      making: message.making,
      // Only the path is stored; thumbnails are re-read from disk on restore.
      attachments: message.attachments?.map(
        ({ previewDataUrl, ...rest }) => ({ ...rest, previewDataUrl: null })
      ),
      // The fold is data, not live state: briefing and counts persist, the
      // open/closed toggle does not.
      compaction: message.compaction
        ? {
            summary: message.compaction.summary,
            tokensIn: message.compaction.tokensIn,
            tokensOut: message.compaction.tokensOut
          }
        : undefined,
      segments: (message.segments ?? []).map((segment): any => {
        switch (segment.kind) {
          case "thinking":
            return {
              kind: "thinking",
              text: segment.text,
              startedMs: segment.startedMs,
              endedMs: segment.endedMs,
              ...(segment.groupId ? { groupId: segment.groupId, at: segment.at } : {})
            };
          case "text":
            return {
              kind: "text",
              text: segment.text,
              ...(segment.groupId ? { groupId: segment.groupId, at: segment.at } : {})
            };
          case "tool":
            return serializeTool(segment);
          case "group":
            return {
              kind: "group",
              id: segment.id,
              status: segment.status,
              depth: segment.depth,
              parentId: segment.parentId,
              items: segment.items.map(serializeTool)
            };
          case "image":
            // Only the path is stored; the data URL is re-read on restore.
            return {
              kind: "image",
              path: segment.path,
              parentId: segment.parentId,
              ...(segment.keep ? { keep: true } : {}),
              ...(segment.video ? { video: true } : {})
            };
          case "note":
            return {
              kind: "note",
              text: segment.text,
              marks: segment.marks,
              ...(segment.groupId ? { groupId: segment.groupId, at: segment.at } : {})
            };
          case "plan":
            return { kind: "plan", id: segment.id, items: segment.items };
          case "subagent":
            return {
              kind: "subagent",
              id: segment.id,
              name: segment.name,
              description: segment.description,
              status: segment.status,
              summary: segment.summary,
              depth: segment.depth,
              parentId: segment.parentId,
              toolCalls: segment.toolCalls,
              toolsUsed: segment.toolsUsed,
              ...(segment.swarm ? { swarm: segment.swarm } : {}),
              ...(segment.startedMs ? { startedMs: segment.startedMs } : {}),
              ...(segment.endedMs ? { endedMs: segment.endedMs } : {}),
              ...(segment.owns?.length ? { owns: segment.owns } : {})
            };
          case "swarm":
            return { kind: "swarm", id: segment.id, total: segment.total, limit: segment.limit };
        }
      })
    }));
  }

  /**
   * Live image thumbnails, keyed by attachment path. Only the phone's copy
   * carries them: they are small enough to publish and never touch the thread
   * file on disk, which keeps its promise of paths alone.
   */
  attachmentPreviews(): Map<string, string> {
    const previews = new Map<string, string>();
    for (const message of this.messages) {
      for (const attachment of message.attachments ?? []) {
        if (attachment.kind === "image" && attachment.previewDataUrl) {
          previews.set(attachment.path, attachment.previewDataUrl);
        }
      }
    }
    // The newest pictures the run looked at or made (view_image, screenshots,
    // generated images): a small copy each, so the phone sees them too.
    const newest: string[] = [];
    for (let m = this.messages.length - 1; m >= 0 && newest.length < PHONE_THUMBS; m--) {
      const segments = this.messages[m].segments ?? [];
      for (let s = segments.length - 1; s >= 0 && newest.length < PHONE_THUMBS; s--) {
        const segment = segments[s];
        if (segment.kind === "image" && !segment.video && !segment.pending && segment.path) newest.push(segment.path);
      }
    }
    for (const path of newest) {
      const thumb = phoneThumbs.get(path);
      if (thumb) previews.set(path, thumb);
      else if (thumb === undefined && !phoneThumbsMaking.has(path)) {
        phoneThumbsMaking.add(path);
        void makePhoneThumb(path)
          .catch(() => "")
          .then((made) => {
            phoneThumbsMaking.delete(path);
            // shortcut: oldest copies go past 200; the phone only shows the newest 4.
            if (phoneThumbs.size >= 200) phoneThumbs.delete(phoneThumbs.keys().next().value!);
            phoneThumbs.set(path, made);
            if (made) this.onPhoneThumb?.();
          });
      }
    }
    return previews;
  }

  /** A small copy for the phone is ready: the host publishes the chat again. */
  onPhoneThumb?: () => void;

  restore(messages: ChatMessageView[]) {
    // Nothing queued from the previous conversation may land in the new one.
    this.discardStream();
    this.clearChoices();
    this.messages = messages.map((message) => this.migrate(message));
    this.openText = null;
    this.openThinking = null;
    releaseClips(this.transcript);
    this.transcript.innerHTML = "";
    // The card was just wiped from the DOM, so drop the stale reference before
    // deciding whether the empty conversation wants one again.
    this.welcome = null;
    this.earlierRow = null;
    // Only the latest messages are drawn; earlier ones wait to be asked for.
    this.hiddenBefore = this.turnStart(this.messages.length - SHOWN_MESSAGES);
    for (const message of this.messages.slice(this.hiddenBefore)) this.renderMessage(message);
    this.syncEarlierRow();
    this.syncWelcome();
    this.pinnedToBottom = true;
    this.scrollEnd(true);
    // The steps' card went with the old transcript; a chat that ends on a
    // read-first reply opens them again.
    this.videoHold = null;
    this.offerVideoSteps();
  }

  /** Older threads stored `thoughts`/`toolRuns`; fold them into segments. */
  private migrate(message: ChatMessageView): ChatMessageView {
    if (message.role !== "assistant") {
      return {
        role: message.role,
        text: message.text,
        sentMs: message.sentMs,
        research: message.research,
        citationStyle: message.citationStyle,
        attachments: message.attachments,
        compaction: message.compaction
      };
    }
    const restored: ChatMessageView = {
      role: "assistant",
      text: message.text,
      streaming: false,
      startedMs: message.startedMs,
      endedMs: message.endedMs,
      endState: message.endState,
      runLook: message.runLook,
      runMax: message.runMax,
      runAstra: message.runAstra,
      runAnthropic: message.runAnthropic,
      runLean: message.runLean,
      runArgon: message.runArgon,
      runFused: message.runFused,
      runModel: message.runModel,
      making: message.making
    };
    if (message.segments && message.segments.length > 0) {
      restored.segments = message.segments.map((segment) => this.rehydrate(segment));
      // Each saved thought goes back inside the group it was part of.
      for (const segment of restored.segments) {
        if ((segment.kind !== "thinking" && segment.kind !== "text" && segment.kind !== "note") || !segment.groupId) {
          continue;
        }
        if (!this.groupById(restored, segment.groupId)) segment.groupId = undefined;
        else if (this.notesStandOut && segment.kind === "text") segment.groupId = undefined;
      }
      // A save still marked running is a run the app closed on: a live run
      // keeps its controller and is never read back from disk. Its steps
      // would spin forever, so they settle as interrupted and the reply
      // says Stopped instead of looking unfinished. On the Chat side such a
      // step is marked stopped, so its row line never shows a tick.
      if (this.chatSide) {
        for (const step of this.rootSteps(restored)) if (step.status === "running") step.stopped = true;
      }
      if (settleStaleRunning(restored.segments) && !restored.endState) {
        restored.endState = { kind: "stopped" };
      }
      // A picture still being made when the app closed is not coming back.
      restored.segments = restored.segments.filter((segment) => !(segment.kind === "image" && segment.pending));
      if (restored.making && !restored.segments.some((segment) => segment.kind === "image" && segment.keep)) restored.making = undefined;
      // Older saves had no reply clock but kept each thought's own times: the
      // "Thought for Xs" row can still say how long the work took.
      const thoughts = restored.segments.filter(
        (segment): segment is ThinkingSegment =>
          segment.kind === "thinking" && segment.startedMs > 0
      );
      if (thoughts.length > 0) {
        if (!restored.startedMs) {
          restored.startedMs = Math.min(...thoughts.map((segment) => segment.startedMs));
        }
        if (!restored.endedMs) {
          restored.endedMs = Math.max(
            ...thoughts.map((segment) => segment.endedMs ?? segment.startedMs)
          );
        }
      }
      // Live runs are never read back from disk: a reply saved mid-run (the app
      // closed under it) is over, and the phone must not show it as still going.
      if (restored.startedMs && !restored.endedMs) restored.endedMs = restored.startedMs;
      return restored;
    }
    const segments: Segment[] = [];
    if (message.thoughts) {
      segments.push({ kind: "thinking", text: message.thoughts, startedMs: 0, endedMs: 0 });
    }
    for (const run of message.toolRuns ?? []) {
      segments.push({
        kind: "tool",
        id: run?.id ?? crypto.randomUUID(),
        name: run?.name ?? "tool",
        args: run?.args ?? {},
        status: run?.status ?? "ok",
        summary: run?.summary ?? "",
        detail: typeof run?.detail === "string" ? run.detail : undefined,
        depth: 0,
        parentId: null
      });
    }
    if (message.text) segments.push({ kind: "text", text: message.text });
    restored.segments = segments;
    return restored;
  }

  /** Restored segments lose their live flags but keep their content. */
  private rehydrate(segment: Segment): Segment {
    if (segment.kind === "group") {
      return {
        kind: "group",
        id: segment.id ?? crypto.randomUUID(),
        items: (segment.items ?? []).map((item) => this.rehydrate(item) as ToolSegment),
        status: segment.status ?? "ok",
        depth: segment.depth ?? 0,
        parentId: segment.parentId ?? null,
        closed: true
      };
    }
    if (segment.kind === "thinking") {
      return {
        kind: "thinking",
        text: segment.text,
        startedMs: segment.startedMs ?? 0,
        endedMs: segment.endedMs ?? segment.startedMs ?? 0,
        ...(segment.groupId ? { groupId: segment.groupId, at: segment.at } : {})
      };
    }
    if (segment.kind === "image") {
      return {
        kind: "image",
        path: segment.path,
        parentId: segment.parentId ?? null,
        ...(segment.keep ? { keep: true } : {}),
        ...(segment.video ? { video: true } : {})
      };
    }
    return segment;
  }

  addUser(
    text: string,
    attachments: AttachmentInfo[] = [],
    research?: ResearchLength,
    citationStyle?: CitationStyle
  ): ChatMessageView {
    this.trimShown();
    const message: ChatMessageView = { role: "user", text, sentMs: Date.now() };
    if (attachments.length > 0) message.attachments = attachments;
    if (research) {
      message.research = research;
      if (citationStyle) message.citationStyle = citationStyle;
    }
    // A new question leaves the answer above it for good: no Redo there.
    for (const old of this.node.querySelectorAll(".msg-redo")) old.remove();
    this.messages.push(message);
    this.renderMessage(message);
    this.syncWelcome();
    this.pinnedToBottom = true;
    this.scrollEnd(true);
    return message;
  }

  addAssistant(): ChatMessageView {
    const startedMs = Date.now();
    const style = this.runStyle ?? this.selectedRunStyle();
    const message: ChatMessageView = {
      role: "assistant",
      text: "",
      segments: [],
      streaming: true,
      startedMs,
      ...style,
      // Fusion shapes how the steps read: stamped once, never re-read from the
      // picker, so turning the switch off later cannot relabel this reply.
      runFused: this.fusion && sellsFusion(this.activeModel),
      runModel: this.activeModel,
      // The model is handed the turn the moment the run starts, so the first
      // thought counts from here and not from its first (possibly late) words.
      thinkFromMs: startedMs,
      groups: new Map()
    };
    this.openText = null;
    // A thought still open in the reply before this one is finished, not just
    // forgotten - forgotten, it stayed live on screen for good.
    this.closeThinking();
    // Asked for a picture or a clip: the placeholder is up from the first
    // moment, and the work behind it stays out of sight (.msg-making).
    // Only a reply that answers the message right above it: one opened later in
    // the same run (after a notice closed the last reply) asked for nothing new.
    const prior = this.messages[this.messages.length - 1];
    const lastUser = prior?.role === "user" ? prior : undefined;
    const before = [...this.messages].reverse().find((item) => item.role === "assistant");
    const after =
      before?.making ??
      (before?.segments?.some((item) => item.kind === "image" && item.keep && !item.pending) ? "image" : null);
    const making = pictureAsk(lastUser?.text ?? "", after);
    if (making) message.making = making;
    this.messages.push(message);
    this.renderMessage(message);
    if (making) {
      this.pushSegment(message, {
        kind: "image",
        path: "",
        parentId: null,
        keep: true,
        ...(making === "video" ? { video: true } : {}),
        pending: true
      });
    }
    // Computer use wears the reply's colours while this run drives: orange
    // for FABLE 5, green for GPT-6 Astra (see cu-look.ts).
    setCuLook(message.runLook === "star" ? "fable" : message.runGlow === "green" ? "astra" : "");
    // The dashboard's paces may have arrived since the model was picked.
    this.syncMeasuredSpeed();
    this.syncWelcome();
    this.scrollEnd();
    return message;
  }

  /**
   * A fast house name (Haiku 5.5, and every name paced above 100 tok/s) reports
   * its own speed with each call: the pill shows that and never guesses from
   * the text on screen. Which names those are is the app's call (Rust).
   */
  private syncMeasuredSpeed() {
    const model = this.activeModel;
    api
      .measuresSpeed(model)
      .then((measured) => {
        if (this.activeModel === model) this.meter.setMeasuredOnly(measured === true);
      })
      .catch(() => {});
  }

  /**
   * Close the reply that is streaming without ending the run. A message the
   * user steered into the task, an answered question, a compaction boundary:
   * each starts a new stretch of transcript, so the reply that was open is
   * finished and folded like any other; whatever streams next is a fresh reply,
   * and the run itself carries on.
   */
  finishOpenReply() {
    const message = this.messages[this.messages.length - 1];
    if (!message || message.role !== "assistant" || !message.streaming) return;
    this.flushStream();
    message.streaming = false;
    this.releaseNote(message);
    this.closeThinking();
    this.closeGroups(message);
    this.settleRunning(message, "finished");
    // A tile no tool has claimed yet makes nothing in this reply: the picture,
    // if one comes, lands in the next reply with its own tile.
    this.dropWaitingPicture(message, false);
    this.settleReply(message);
  }

  /**
   * A placeholder still waiting goes (all of them when the run ended, else only
   * the ones no tool has claimed), and with no made picture or clip left the
   * steps show again. Screenshots are pictures too, but not made ones (`keep`).
   */
  private dropWaitingPicture(message: ChatMessageView, all: boolean) {
    const segments = message.segments ?? [];
    for (const waiting of segments.filter((item) => item.kind === "image" && item.pending === true && (all || !item.toolId))) {
      segments.splice(segments.indexOf(waiting), 1);
      if (waiting.kind === "image") waiting.el?.remove();
    }
    if (message.making && !segments.some((item) => item.kind === "image" && item.keep)) {
      message.making = undefined;
      message.el?.classList.remove("msg-making");
    }
  }

  /**
   * A temporary card in the transcript: usage limits, account notices. It is
   * live status rather than conversation history, so it never reaches storage.
   */
  addNotice(notice: NoticeContent): HTMLElement {
    // A notice lands between replies; a question round is the one that can
    // arrive mid-run. The reply that was open ends here so it folds away
    // instead of hanging open with the notice pinned under it.
    this.finishOpenReply();
    // A limit card replaces the limit cards still showing right above it, so
    // repeated stops never stack; ones with conversation in between stay.
    if (notice.kind === "limit") {
      while (this.messages[this.messages.length - 1]?.notice?.kind === "limit") {
        this.messages.pop()?.el?.remove();
      }
    }
    const message: ChatMessageView = { role: "system", text: notice.title, notice };
    this.messages.push(message);
    this.renderMessage(message);
    this.syncWelcome();
    this.pinnedToBottom = true;
    this.scrollEnd(true);
    return message.el!;
  }

  /**
   * A card the app draws itself (the /boost shop) at the end of the
   * transcript. Like a notice it is live UI: system messages are never stored
   * and never part of what the model reads.
   */
  addCard(title: string, card: HTMLElement): HTMLElement {
    this.finishOpenReply();
    const message: ChatMessageView = { role: "system", text: title, card };
    this.messages.push(message);
    this.renderMessage(message);
    this.syncWelcome();
    this.pinnedToBottom = true;
    this.scrollEnd(true);
    return message.el!;
  }

  /**
   * The send that just left stays editable until the run's first activity
   * lands - the model has not read it yet, so pulling it back costs nothing.
   * The affordance rides on the sent bubble and drops away the moment anything
   * arrives for the run; pressing Up in an empty box recalls it too.
   */
  armSendRecall(fire: () => void) {
    const assistant = this.messages[this.messages.length - 1];
    const user = this.messages[this.messages.length - 2];
    if (assistant?.role !== "assistant" || !assistant.streaming) return;
    if (user?.role !== "user") return;
    // A new run never inherits a dead run's swallow flag.
    this.swallowEnd = false;
    this.recallable = { user, assistant };
    this.onRecall = fire;
    this.stopBtn.title = "Stop and edit your message (Esc)";
    const bubble = user.el?.querySelector<HTMLElement>(".user-bubble");
    if (!bubble) return;
    this.mountEditButton(bubble);
  }

  /** The run's first activity seals the send it began on. */
  sealSend() {
    if (!this.recallable) return;
    this.recallable.user.el?.querySelector(".bubble-edit")?.remove();
    this.recallable = null;
    this.onRecall = null;
    if (!this.stopBtn.disabled) this.stopBtn.title = "Stop (Esc)";
  }

  /**
   * A failed run's "Try again": send the message that card failed on again,
   * attachments and all. An older card still on screen resends its own prompt.
   */
  retryLast(card?: HTMLElement) {
    const at = card ? this.messages.findIndex((message) => message.el === card) : -1;
    const before = at < 0 ? this.messages : this.messages.slice(0, at);
    const last = [...before].reverse().find((message) => message.role === "user");
    if (last?.text) this.onSend?.(last.text, last.attachments ?? [], undefined, last.research, last.citationStyle);
  }

  /** Pull the just-sent message back into the composer for editing. */
  private recallSent() {
    const pending = this.recallable;
    if (!pending) return;
    this.recallable = null;
    this.stopBtn.title = "Stop (Esc)";
    const fire = this.onRecall;
    this.onRecall = null;
    // The run it started is told to stop; its end event lands after the rows
    // are gone, so it is swallowed rather than settling an empty reply.
    this.swallowEnd = true;
    fire?.();
    // Streaming paint may still point at the removed reply: drop every live
    // reference so a queued repaint cannot draw into a node that is gone.
    this.openText = null;
    this.openThinking = null;
    this.dirtyText.clear();
    this.dirtyThinking.clear();
    for (const message of [pending.assistant, pending.user]) {
      const index = this.messages.indexOf(message);
      if (index >= 0) this.messages.splice(index, 1);
      message.el?.remove();
    }
    this.syncWelcome();
    // The composer goes back to Send right away: the recalled run is already
    // stopping, and a resend lands in the queue until its end event settles it.
    this.setRunning(false);
    this.restoreDraft(
      pending.user.text ?? "",
      pending.user.attachments ?? [],
      pending.user.research,
      pending.user.citationStyle
    );
  }

  /** Send what the composer holds, as the Send button does. */
  sendDraft() {
    this.dispatch();
  }

  /** Words, pastes or files sit in the box, not sent yet. */
  hasDraft(): boolean {
    return this.input.value.trim() !== "" || this.pastes.length > 0 || this.pending.length > 0;
  }

  /** Put a refused draft back in the composer so nothing typed is lost. */
  restoreDraft(text: string, attachments: AttachmentInfo[] = [], research?: ResearchLength, citationStyle?: CitationStyle) {
    // A Research send turned the toggle off; the refused draft gets it back.
    if (research) this.setResearch(true, research, citationStyle);
    const { typed, pastes } = splitPasted(withoutReadFirst(text));
    if (typed) this.input.value = typed;
    if (pastes.length > 0) {
      this.pastes = pastes;
      this.renderTray();
    }
    if (attachments.length > 0) {
      this.pending = attachments.slice();
      this.renderTray();
    }
    this.autoGrow();
    this.focusInput();
  }

  private showWelcome() {
    const welcome = document.createElement("div");
    welcome.className = "welcome";
    const h1 = document.createElement("h1");
    h1.textContent = this.welcomeTitle;
    const p = document.createElement("p");
    p.textContent = this.welcomeText;
    welcome.appendChild(this.welcomeHero ? this.welcomeHero() : h1);
    welcome.appendChild(p);
    const action = this.welcomeAction;
    if (action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn primary welcome-action";
      button.textContent = action.label;
      button.addEventListener("click", () => action.run());
      welcome.appendChild(button);
    }
    if (this.welcomeIdeas?.length) {
      const row = document.createElement("div");
      row.className = "welcome-ideas";
      for (const idea of this.welcomeIdeas) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "welcome-idea";
        const head = document.createElement("span");
        head.className = "welcome-idea-head";
        const badge = document.createElement("span");
        badge.className = "welcome-idea-icon";
        badge.appendChild(icon(idea.icon, 14));
        const title = document.createElement("span");
        title.className = "welcome-idea-title";
        title.textContent = idea.label;
        head.append(badge, title);
        const hint = document.createElement("span");
        hint.className = "welcome-idea-hint";
        hint.textContent = idea.hint;
        button.append(head, hint);
        button.addEventListener("click", () => this.useIdea(idea));
        row.appendChild(button);
      }
      welcome.appendChild(row);
    }
    this.welcome = welcome;
    this.transcript.appendChild(welcome);
    this.dropTemplates();
    if (this.offerTemplates) {
      // The box rises under the name, and the templates sit below it.
      this.node.classList.add("is-welcome");
      this.templateRow = buildTemplateRow((id) => this.onTemplate?.(id));
      this.composerBox.after(this.templateRow);
    }
    // The app's own name is heaped from leaves, like the cover's; a side
    // chat's title stays text. Deferred, so the chat never waits on a paint.
    // Chuelo, the 3D mascot, leans on the end of the name (mascot.ts).
    if (this.welcomeTitle === "HORMACHUELOS" && !this.welcomeHero) {
      window.setTimeout(() => {
        leafWordInto([h1], this.welcomeTitle, WELCOME_LEAF_EM);
        mountMascot(h1);
      }, 0);
    }
  }

  /**
   * The hero card belongs to an empty conversation only: it goes away as soon
   * as the first message is sent, and comes back on a fresh chat.
   */
  private syncWelcome() {
    const hasConversation = this.chatSide
      ? this.messages.some((m) => m.role !== "system" || m.notice?.kind !== "auth")
      : this.messages.length > 0;
    if (hasConversation) {
      this.welcome?.remove();
      this.welcome = null;
      this.dropTemplates();
      return;
    }
    if (!this.welcome) this.showWelcome();
    else if (this.transcript.lastElementChild !== this.welcome) this.transcript.appendChild(this.welcome);
  }

  /** The empty chat's line, a button under it or tap-to-try ideas; an open empty chat redraws. */
  setWelcomeLine(text: string, action: { label: string; run: () => void } | null = null, ideas: ChatIdea[] | null = null) {
    this.welcomeText = text;
    this.welcomeAction = action;
    this.welcomeIdeas = ideas;
    if (!this.welcome) return;
    this.welcome.remove();
    this.welcome = null;
    this.syncWelcome();
  }

  /** A tapped starter card: fills the box and turns on Research or the Document Editor when appropriate. */
  private useIdea(idea: ChatIdea) {
    this.input.value = withIdea(this.input.value, idea.prompt);
    this.input.dispatchEvent(new Event("input", { bubbles: true }));
    this.autoGrow();
    this.focusInput();
    this.input.setSelectionRange(this.input.value.length, this.input.value.length);
    if (idea.research && !this.researching) this.setResearch(true);
    if (idea.openDoc && this.docBtn?.getAttribute("aria-pressed") !== "true") this.onToggleDoc?.();
    if (idea.pickFile) void this.pickFiles();
  }

  /** Turn temporary private mode on or off for this chat window. */
  setEphemeral(on: boolean) {
    this.node.classList.toggle("is-ephemeral", on);
    if (!on) {
      this.ephemeralBanner?.remove();
      this.ephemeralBanner = null;
      return;
    }
    if (this.ephemeralBanner) return;
    const banner = document.createElement("div");
    banner.className = "ephemeral-banner";
    const text = document.createElement("span");
    text.textContent = "Temporary private chat · Not saved to history or AI memory";
    const exit = document.createElement("button");
    exit.type = "button";
    exit.className = "ephemeral-exit";
    exit.textContent = "Normal chat";
    exit.addEventListener("click", () => this.onExitPrivate?.());
    banner.append(icon("eyeOff", 14), text, exit);
    this.node.prepend(banner);
    this.ephemeralBanner = banner;
  }

  /**
   * The Chat side: its own look (`.on-chat-side`; `.chat-side` is the narrow
   * side and split panes' class), and no Improve, goal bar, slash menu, style
   * picker or video steps.
   */
  setChatSide(on: boolean) {
    this.chatSide = on;
    this.node.classList.toggle("on-chat-side", on);
    this.syncMax();
    // Research and Document are the Chat side's: on the Code side neither is in the page at all.
    if (on && !this.researchBox) {
      this.researchBox = this.buildResearchBox();
      this.controlsSlot.after(this.researchBox);
    } else if (!on && this.researchBox) {
      this.setResearch(false);
      this.researchBox.remove();
      this.researchBox = this.researchBtn = this.researchChips = this.researchStyleBtn = null;
    }
    if (on && !this.docBtn) {
      this.docBtn = this.buildDocButton();
      (this.researchBox ?? this.controlsSlot).after(this.docBtn);
    } else if (!on && this.docBtn) {
      this.docBtn.remove();
      this.docBtn = null;
    }
    this.syncPlaceholder();
    if (on) {
      this.dropTemplates();
      this.closeStylePicker();
      this.syncSlashMenu();
    }
  }

  /** The Bridge side: hide Code-only composer controls (.on-bridge-side). */
  setBridgeSide(on: boolean) {
    this.bridgeSide = on;
    this.node.classList.toggle("on-bridge-side", on);
    if (on) {
      this.dropTemplates();
      this.closeStylePicker();
      this.syncSlashMenu();
    }
  }

  /** The Chat side's Document toggle, right beside Research: opens or hides the side-by-side editor. */
  private buildDocButton(): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "doc-toggle";
    button.title = "Open side-by-side document editor";
    button.setAttribute("aria-pressed", "false");
    const word = document.createElement("span");
    word.textContent = "Document";
    button.append(icon("columns", 14), word);
    button.addEventListener("click", () => this.onToggleDoc?.());
    return button;
  }

  /** Reflect whether the side-by-side Document Editor is open for this chat. */
  setDocOpen(open: boolean) {
    this.docBtn?.setAttribute("aria-pressed", String(open));
  }

  /** Text of the most recent assistant reply (used when opening the Document Editor). */
  lastAnswerText(): string {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role !== "assistant") continue;
      const text = answerText(m.text, m.segments).trim();
      if (text) return text;
    }
    return "";
  }

  /** The Research toggle (book and word) with Short, Standard and Long beside it while it is on. */
  private buildResearchBox(): HTMLElement {
    const box = document.createElement("div");
    box.className = "research-box";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "research-toggle";
    button.title = "Write a report with sources";
    button.setAttribute("aria-pressed", "false");
    const word = document.createElement("span");
    word.textContent = "Research";
    button.append(icon("book", 14), word);
    button.addEventListener("click", () => this.setResearch(!this.researching));
    const chips = document.createElement("div");
    chips.className = "research-lengths";
    chips.setAttribute("role", "radiogroup");
    chips.setAttribute("aria-label", "Report length");
    chips.hidden = true;
    for (const { id, label } of RESEARCH_LENGTHS) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "research-length";
      chip.dataset["length"] = id;
      chip.setAttribute("role", "radio");
      chip.textContent = label;
      chip.addEventListener("click", () => this.setResearchLength(id));
      chips.appendChild(chip);
    }
    // Arrow keys move the pick along the row, as a radio group does.
    chips.addEventListener("keydown", (event) => {
      const step = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const at = RESEARCH_LENGTHS.findIndex((item) => item.id === this.researchLength);
      const next = RESEARCH_LENGTHS[(at + step + RESEARCH_LENGTHS.length) % RESEARCH_LENGTHS.length];
      this.setResearchLength(next.id);
      chips.querySelector<HTMLElement>(`[data-length="${next.id}"]`)?.focus();
    });
    const styleBtn = document.createElement("button");
    styleBtn.type = "button";
    styleBtn.className = "research-style-btn";
    styleBtn.title = "Citation style for sources";
    styleBtn.setAttribute("aria-haspopup", "menu");
    styleBtn.hidden = true;
    const styleWord = document.createElement("span");
    styleBtn.append(styleWord, icon("down", 12));
    styleBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const rect = styleBtn.getBoundingClientRect();
      const entries = CITATION_STYLES.map((item) => ({
        label: item.label,
        detail: item.detail,
        checked: item.id === this.researchStyle,
        run: () => this.setResearchStyle(item.id, true)
      }));
      showRichMenu(rect.left, rect.top - 6, entries, "Citation style", true, styleBtn);
    });
    box.append(button, chips, styleBtn);
    this.researchBtn = button;
    this.researchChips = chips;
    this.researchStyleBtn = styleBtn;
    this.setResearchLength(DEFAULT_LENGTH);
    this.setResearchStyle(this.researchStyle, false);
    return box;
  }

  /** Turn Research on or off. Either way the length starts again at the default, while citation style stays sticky. */
  private setResearch(on: boolean, length: ResearchLength = DEFAULT_LENGTH, citationStyle?: CitationStyle) {
    if (!this.researchBtn || !this.researchChips) return;
    this.researching = on;
    this.researchBtn.setAttribute("aria-pressed", String(on));
    this.researchChips.hidden = !on;
    if (this.researchStyleBtn) this.researchStyleBtn.hidden = !on;
    this.setResearchLength(length);
    if (citationStyle) this.setResearchStyle(citationStyle, false);
    this.syncPlaceholder();
  }

  private setResearchStyle(style: CitationStyle, persist = false) {
    this.researchStyle = style;
    if (persist) saveCitationStyle(style);
    if (this.researchStyleBtn) {
      const label = CITATION_STYLES.find((item) => item.id === style)?.label ?? "APA";
      const word = this.researchStyleBtn.querySelector("span");
      if (word) word.textContent = label;
      this.researchStyleBtn.setAttribute("aria-label", `Citation style: ${label}`);
    }
  }

  private setResearchLength(length: ResearchLength) {
    this.researchLength = length;
    for (const chip of this.researchChips?.querySelectorAll<HTMLElement>(".research-length") ?? []) {
      const picked = chip.dataset["length"] === length;
      chip.setAttribute("aria-checked", String(picked));
      chip.tabIndex = picked ? 0 : -1;
    }
  }

  /** The start page's extras go with the hero card: the template row, and the centred layout. */
  private dropTemplates() {
    this.templateRow?.remove();
    this.templateRow = null;
    this.node.classList.remove("is-welcome");
  }

  /** Clear the conversation and put the welcome card back. */
  resetToWelcome() {
    this.discardStream();
    this.clearChoices();
    this.messages = [];
    this.hiddenBefore = 0;
    this.earlierRow = null;
    this.openText = null;
    this.openThinking = null;
    releaseClips(this.transcript);
    this.transcript.innerHTML = "";
    this.welcome = null;
    this.syncWelcome();
    this.pinnedToBottom = true;
    this.scrollEnd(true);
  }

  /**
   * A chat node that leaves the page loses the transcript's scroll offset with
   * it, so switching conversations would land on the first message instead of
   * where the reader stopped. Stash the offset before the node goes.
   */
  saveScroll() {
    this.savedScrollTop = this.transcript.scrollTop;
  }

  /**
   * The other half of saveScroll(): the node is back on the page, so put the
   * view where it was. A reader who was following the stream re-pins to the
   * newest message; one who was back in history keeps the offset they left on.
   */
  resumeScroll() {
    // Chuelo freed itself when this chat left the screen; an empty chat back on
    // screen gets a fresh one (mascot.ts skips it when one is already there).
    const title = this.welcome?.querySelector("h1");
    if (title && this.welcomeTitle === "HORMACHUELOS") mountMascot(title);
    const top = this.savedScrollTop;
    this.savedScrollTop = null;
    if (this.pinnedToBottom) {
      // A thread restored while detached could only ask for the end; this is
      // the first time a layout exists to actually go there.
      this.scrollEnd(true);
      return;
    }
    if (top !== null) this.transcript.scrollTop = top;
    // The offset moved without a scroll event, and its old value died with
    // the detached layout: direction tracking restarts from where the view is.
    this.lastScrollTop = this.transcript.scrollTop;
    if (this.isAtBottom()) this.pinnedToBottom = true;
    this.syncJumpButtons();
  }

  private renderMessage(message: ChatMessageView, before: Node | null = null) {
    const el = document.createElement("div");
    el.className = `msg msg-${message.role}`;
    if (message.role === "assistant") {
      // Older saved replies have no maker stamp; use the selected look once on
      // restore, then keep that choice through later picker changes and saves.
      message.runLook ??= this.pickedLook();
      message.runMax ??= this.maxPower;
      message.runAstra ??= this.astra;
      message.runAnthropic ??= isAnthropicModel(this.activeModel);
      message.runLean ??= this.lean;
      message.runGlow ??= isAstraFamily(this.activeModel) ? "green" : "none";
      message.runHouse ??= isHouseAlias(this.activeModel);
      // Older saved replies have no model stamp: read it once from the picker on
      // restore, the same way `runLook` is settled, then keep it through picks.
      message.runModel ??= this.activeModel;
      el.dataset["runLook"] = message.runLook;
      el.dataset["runGlow"] = message.runGlow;
      el.dataset["runMax"] = message.runMax ? "1" : "0";
      el.dataset["runAstra"] = message.runAstra ? "1" : "0";
      el.dataset["runAnthropic"] = message.runAnthropic ? "1" : "0";
      el.dataset["runLean"] = message.runLean ? "1" : "0";
      el.dataset["runHouse"] = message.runHouse ? "1" : "0";
      el.dataset["runFused"] = message.runFused ? "1" : "0";
      el.classList.toggle("msg-making", Boolean(message.making));
    }
    if (message.compaction) {
      el.classList.add("msg-compaction");
      el.appendChild(this.renderCompaction(message.compaction));
    } else if (message.role === "system" && message.notice) {
      el.appendChild(this.renderNotice(message.notice));
    } else if (message.role === "system" && message.card) {
      el.appendChild(message.card);
    } else if (message.role === "user") {
      const bubble = document.createElement("div");
      bubble.className = "user-bubble";
      // A video ask shows the user's words, not the read-first line sent with them.
      const { typed, pastes } = splitPasted(withoutReadFirst(message.text ?? ""));
      if (typed) {
        const text = document.createElement("div");
        text.className = "user-bubble-text";
        // A /swarm message leads with the word "swarm" in violet, then the task.
        const rest = swarmRest(typed);
        if (rest === null) {
          text.textContent = typed;
        } else {
          const word = document.createElement("span");
          word.className = "swarm-word";
          word.textContent = "swarm";
          text.append(word, rest);
        }
        bubble.appendChild(text);
        // A very long message folds to a few lines so the chat stays readable.
        if (typed.length > BUBBLE_FOLD_CHARS || lineCount(typed) > BUBBLE_FOLD_LINES) {
          text.classList.add("folded");
          const more = document.createElement("button");
          more.type = "button";
          more.className = "bubble-more";
          more.textContent = "Show more";
          more.addEventListener("click", () => {
            const folded = text.classList.toggle("folded");
            more.textContent = folded ? "Show more" : "Show less";
          });
          bubble.appendChild(more);
        }
      }
      if (message.research) {
        const chip = document.createElement("div");
        chip.className = "user-bubble-research";
        chip.textContent = researchChip(message.research, message.citationStyle);
        bubble.appendChild(chip);
      }
      for (const paste of pastes) this.renderSentPaste(bubble, paste);
      // Pictures and videos sit above the bubble as themselves; other files
      // stay inside it as chips.
      const media = message.attachments?.length ? this.renderMessageAttachments(bubble, message.attachments) : null;
      this.mountBubbleActions(bubble, message);
      if (media) {
        const stack = document.createElement("div");
        stack.className = "user-stack";
        stack.appendChild(media);
        // Only pictures or videos, no words: the bubble keeps just its actions.
        if (bubble.children.length === 1) bubble.classList.add("user-bubble-empty");
        stack.appendChild(bubble);
        el.appendChild(stack);
      } else {
        el.appendChild(bubble);
      }
    } else {
      // Replies carry no avatar badge or decorative glyphs, so the content
      // starts flush with the column edge.
      const body = document.createElement("div");
      body.className = "assistant-body";
      el.appendChild(body);
      message.bodyEl = body;
      message.groups = new Map();
      const segments = message.segments ?? [];
      // Only a reply that is still streaming is "thinking"; a restored empty
      // reply must not spin forever.
      if (segments.length === 0 && message.streaming) this.syncActivity(message);
      for (const segment of segments) this.renderSegment(message, segment);
      // A reply restored from disk arrives already finished, so it folds into
      // the same short shape it had when it was written. A Chat row folds as it
      // did live first, so its notes and answer land as they did.
      if (this.chatSide && !message.streaming) this.foldWork(message);
      this.foldWork(message, !message.streaming);
      if (!message.streaming) this.renderReplyActions(message);
    }
    message.el = el;
    this.transcript.insertBefore(el, before);
  }

  /**
   * Where a page of messages should start: at `index`, moved back to the
   * user's message that opens its turn, so a page never starts mid-reply.
   */
  private turnStart(index: number): number {
    if (index <= 0) return 0;
    let at = Math.min(index, this.messages.length);
    while (at > 0 && this.messages[at]?.role !== "user") at--;
    return at;
  }

  /** The "Show earlier messages" row: at the top while anything is hidden. */
  private syncEarlierRow() {
    if (this.hiddenBefore <= 0) {
      this.earlierRow?.remove();
      this.earlierRow = null;
      return;
    }
    if (!this.earlierRow) {
      const row = document.createElement("div");
      row.className = "earlier-row";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "earlier-btn";
      button.addEventListener("click", () => this.showEarlier());
      row.appendChild(button);
      this.earlierRow = row;
    }
    const button = this.earlierRow.firstElementChild as HTMLButtonElement;
    const count = this.hiddenBefore;
    button.textContent = `Show earlier messages (${count})`;
    if (this.transcript.firstChild !== this.earlierRow) {
      this.transcript.insertBefore(this.earlierRow, this.transcript.firstChild);
    }
  }

  /** Bring back the next page of earlier messages, keeping the reader's place. */
  showEarlier() {
    if (this.hiddenBefore <= 0) return;
    const start = this.turnStart(this.hiddenBefore - EARLIER_PAGE);
    const anchor = this.messages[this.hiddenBefore]?.el ?? null;
    const el = this.transcript;
    const heightBefore = el.scrollHeight;
    const topBefore = el.scrollTop;
    for (const message of this.messages.slice(start, this.hiddenBefore)) {
      // A message put away earlier comes back exactly as it was.
      if (message.el) el.insertBefore(message.el, anchor);
      else this.renderMessage(message, anchor);
    }
    this.hiddenBefore = start;
    this.syncEarlierRow();
    el.scrollTop = topBefore + (el.scrollHeight - heightBefore);
    this.syncJumpButtons();
  }

  /**
   * A live chat that has grown long puts its oldest messages away (they stay
   * whole, off the page, and come back with "Show earlier messages"). Only
   * while the reader is at the bottom, so nothing moves under someone reading.
   */
  private trimShown() {
    if (!this.pinnedToBottom) return;
    if (this.messages.length - this.hiddenBefore <= LIVE_MAX_MESSAGES) return;
    const start = this.turnStart(this.messages.length - SHOWN_MESSAGES);
    if (start <= this.hiddenBefore) return;
    for (const message of this.messages.slice(this.hiddenBefore, start)) message.el?.remove();
    this.hiddenBefore = start;
    this.syncEarlierRow();
  }

  /** The one copy control a message has, in its hover line. */
  private copyButton(message: ChatMessageView): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "msg-copy";
    button.title = "Copy";
    button.setAttribute("aria-label", "Copy message");
    button.appendChild(icon("copy", 14));
    button.addEventListener("click", () => void this.copyMessage(message, button));
    return button;
  }
  /** A small icon button in a reply's hover line, drawn like Copy. */
  private actionButton(name: string, label: string, act: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "msg-copy";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.appendChild(icon(name, 14));
    button.addEventListener("click", act);
    return button;
  }

  /** Listen / Stop button and reading-speed toggle for finished Chat answers. */
  private listenButton(message: ChatMessageView): HTMLElement {
    const id = `${message.sentMs ?? message.endedMs ?? Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const wrap = document.createElement("span");
    wrap.className = "msg-listen-wrap";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "msg-copy msg-listen";

    const rateBtn = document.createElement("button");
    rateBtn.type = "button";
    rateBtn.className = "msg-listen-rate";
    rateBtn.title = "Change reading speed";
    rateBtn.textContent = formatReadRate(loadReadRate());

    const sync = (speaking: boolean) => {
      btn.classList.toggle("is-speaking", speaking);
      btn.setAttribute("aria-pressed", String(speaking));
      btn.title = speaking ? "Stop reading" : "Read answer aloud";
      btn.setAttribute("aria-label", speaking ? "Stop reading" : "Read answer aloud");
      btn.replaceChildren(icon(speaking ? "stop" : "volume", 14));
      rateBtn.hidden = !speaking;
      if (speaking) {
        const rateText = formatReadRate(loadReadRate());
        rateBtn.textContent = rateText;
        rateBtn.setAttribute("aria-label", `Reading speed: ${rateText}`);
      }
    };
    sync(false);

    btn.addEventListener("click", () => {
      if (readAloud.isSpeaking(id)) {
        readAloud.stop();
        return;
      }
      if (!readAloud.available()) {
        showToast("Read aloud is not available on this device", true);
        return;
      }
      const text = stripDocTagsForDisplay(answerText(message.text, message.segments));
      if (!readAloud.start(id, text, sync)) {
        showToast("Nothing to read aloud in this answer");
      }
    });

    rateBtn.addEventListener("click", () => {
      const next = nextReadRate(loadReadRate());
      saveReadRate(next);
      const rateText = formatReadRate(next);
      rateBtn.textContent = rateText;
      rateBtn.setAttribute("aria-label", `Reading speed: ${rateText}`);
      readAloud.setRate(next);
    });

    wrap.append(btn, rateBtn);
    return wrap;
  }

  /** "Redo": the chat's last question asked again for a new answer. The old
   *  answer leaves the chat, and with it the history the next run reads. */
  private redoAnswer(message: ChatMessageView) {
    if (this.running) {
      showToast("Wait for the answer to finish, then redo it");
      return;
    }
    const from = redoFrom(this.messages, this.messages.indexOf(message));
    if (from === null) return;
    const question = this.messages[from];
    for (const gone of this.messages.splice(from)) {
      if (gone.el?.querySelector(".msg-listen.is-speaking")) readAloud.stop();
      gone.el?.remove();
    }
    this.openText = null;
    this.openThinking = null;
    this.dirtyText.clear();
    this.dirtyThinking.clear();
    this.onSend?.(question.text ?? "", question.attachments ?? [], undefined, question.research);
  }
  /** Export a Chat answer to Word (.docx), PowerPoint (.pptx), or Excel (.xlsx). */
  private async saveAnswerExport(
    message: ChatMessageView,
    ext: "docx" | "pptx" | "xlsx",
    label: string,
    save: (markdown: string, suggestedName: string) => Promise<string | null>
  ) {
    const text = stripDocTagsForDisplay(answerText(message.text, message.segments));
    try {
      const saved = await save(text, answerFileName(text, ext));
      if (saved) showToast(`Saved ${fileNameFromPath(saved)}`);
    } catch (error) {
      showToast(`Could not save the ${label}: ${String(error)}`, true);
    }
  }
  /** "Print or save as PDF": the system's print window with the answer alone
   *  on the page, as it shows here (diagrams and pictures included); its PDF
   *  printer saves the file, named after the answer. */
  private printAnswer(message: ChatMessageView) {
    document.getElementById("print-sheet")?.remove();
    const sheet = document.createElement("div");
    sheet.id = "print-sheet";
    const shown = answerPieces(message.segments ?? []).flatMap((segment) =>
      segment.kind === "text" && segment.el ? [segment.el.cloneNode(true)] : []
    );
    if (shown.length) sheet.append(...shown);
    else sheet.innerHTML = renderMarkdown(message.text);
    document.body.appendChild(sheet);
    document.body.classList.add("printing-answer");
    const title = document.title;
    document.title = answerFileName(answerText(message.text, message.segments), "pdf").replace(/\.pdf$/, "");
    const done = () => {
      sheet.remove();
      document.body.classList.remove("printing-answer");
      document.title = title;
    };
    window.addEventListener("afterprint", done, { once: true });
    window.print();
  }

  /**
   * The line under a sent message, shown while the pointer is on the message:
   * "9/12/2026-9:11 AM", then Copy, and - while the run has not started on it
   * yet - edit, which pulls the message back into the box.
   *
   * It hangs below the bubble, in the gap before the next message, so it takes
   * no room of its own. Edit is an icon beside copy so it reads as a control,
   * not as part of what the user typed.
   */
  private mountBubbleActions(bubble: HTMLElement, message: ChatMessageView) {
    const row = document.createElement("div");
    row.className = "bubble-actions";
    const stamp = stampText(message.sentMs);
    if (stamp) row.appendChild(this.stampLabel(stamp));
    if (message.text) row.appendChild(this.copyButton(message));
    bubble.appendChild(row);
  }

  private stampLabel(text: string): HTMLElement {
    const label = document.createElement("span");
    label.className = "msg-stamp";
    label.textContent = text;
    return label;
  }

  /** Put the edit control beside copy, for a send that can still be recalled. */
  private mountEditButton(bubble: HTMLElement) {
    if (bubble.querySelector(".bubble-edit")) return;
    const row = bubble.querySelector(".bubble-actions");
    if (!row) return;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "msg-copy bubble-edit";
    edit.title = "Edit this message - the model has not started on it yet";
    edit.setAttribute("aria-label", "Edit message");
    edit.appendChild(icon("edit", 14));
    edit.addEventListener("click", () => this.recallSent());
    row.appendChild(edit);
  }

  private async copyMessage(message: ChatMessageView, button: HTMLButtonElement) {
    const text = message.role === "user" ? withoutReadFirst(message.text ?? "") : (message.text ?? "");
    if (!text) return;
    if (!(await this.writeClipboard(text))) return;
    // The click deserves a visible nod: a check mark for a beat.
    button.classList.add("copied");
    button.title = "Copied";
    button.replaceChildren(icon("check", 14));
    window.setTimeout(() => {
      button.classList.remove("copied");
      button.title = "Copy";
      button.replaceChildren(icon("copy", 14));
    }, 1200);
  }

  private async writeClipboard(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      showToast("Could not copy to clipboard", true);
      return false;
    }
  }

  /**
   * The line under a finished reply, shown while the pointer is on the reply:
   * "9/12/2026-9:11 AM-3m 21s", then Copy. It sits where reading ends, so a
   * long answer never needs a scroll back up. A run that did not finish says
   * how it ended first; one that did needs no word for it.
   */
  private renderReplyActions(message: ChatMessageView) {
    this.renderFilesLine(message);
    const hasText = Boolean(message.text?.trim());
    if (message.actionsEl || !message.bodyEl || (!hasText && !message.endState)) return;
    const row = document.createElement("div");
    row.className = "reply-actions";
    if (message.endState && message.endState.kind !== "done") {
      // "Stopped: usage limit reached" must be seen without a hover.
      row.classList.add("has-ending");
      row.appendChild(this.endChip(message));
    }
    const took = message.startedMs && message.endedMs ? message.endedMs - message.startedMs : 0;
    const stamp = stampText(message.endedMs, took);
    if (stamp) row.appendChild(this.stampLabel(stamp));
    if (hasText) row.appendChild(this.copyButton(message));
    if (hasText && this.chatSide && message.role === "assistant") {
      // Only the chat's last answer can be redone: an older one's Redo goes.
      for (const old of this.node.querySelectorAll(".msg-redo")) old.remove();
      const redo = this.actionButton("refresh", "Redo this answer", () => this.redoAnswer(message));
      redo.classList.add("msg-redo");
      row.append(
        redo,
        this.listenButton(message),
        this.actionButton("columns", "Edit side by side", () => {
          const text = stripDocTagsForDisplay(answerText(message.text, message.segments));
          this.onOpenDoc?.(text);
        }),
        this.actionButton("file", "Save as Word document (.docx)", () =>
          void this.saveAnswerExport(message, "docx", "Word document", api.saveWordAs)
        ),
        this.actionButton("slides", "Save as PowerPoint slides (.pptx)", () =>
          void this.saveAnswerExport(message, "pptx", "PowerPoint slides", api.savePptxAs)
        ),
        this.actionButton("table", "Save as Excel spreadsheet (.xlsx)", () =>
          void this.saveAnswerExport(message, "xlsx", "Excel spreadsheet", api.saveXlsxAs)
        ),
        this.actionButton("printer", "Print or save as PDF", () => this.printAnswer(message)),
        this.actionButton("code", "Build this in Code", () => {
          const text = stripDocTagsForDisplay(answerText(message.text, message.segments));
          this.onMoveToCode?.(text);
        })
      );
    }
    if (!row.firstChild) return;
    // The proof badge stays in view; the line under it waits for hover.
    if (message.endState?.proof) {
      message.bodyEl.appendChild(proofBadge(message.endState.proof, () => this.draftAd()));
    }
    message.actionsEl = row;
    message.bodyEl.appendChild(row);
  }

  /**
   * The "3 files changed" line under a finished reply that changed files: the
   * files by name, how many are new, edited and deleted, and a check once the
   * run's own check found them saved. It says what the reply's own "Files
   * changed:" line said, so that line is no longer shown.
   */
  private renderFilesLine(message: ChatMessageView) {
    if (message.filesEl || !message.bodyEl || message.streaming) return;
    const segments = message.segments ?? [];
    const project = this.projectFolder();
    const changes = filesChanged(fileSteps(segments), project);
    if (changes.length === 0) return;
    const card = filesCard(changes, {
      project,
      saved: segments.some((segment) => segment.kind === "note" && SAVED_NOTE.test(segment.text)),
      paintStep: (step, el) => paintStepBody(el, step),
      showInFolder: (path) =>
        void api
          .showPathInFolder(path, project)
          .catch(() => showToast("That file isn't on this PC any more (it may have moved or been deleted).", true))
    });
    message.filesEl = card;
    message.bodyEl.appendChild(card);
    const answer = this.answerSegment(segments);
    if (answer?.kind === "text" && withoutFilesLine(answer.text) !== answer.text) {
      answer.hideFilesLine = true;
      this.paintReply(answer);
    }
  }

  /** "Stopped by you", "Stopped: step limit", ... - how a run that did not finish ended. */
  private endChip(message: ChatMessageView): HTMLElement {
    const chip = document.createElement("span");
    const kind = message.endState?.kind ?? "done";
    chip.className = `run-end run-end-${kind}`;
    const words: Record<RunEnd["kind"], [string, string, string]> = {
      done: ["check", "Finished", "The run finished on its own"],
      stopped: ["stop", "Stopped by you", "You stopped this run; send a message to carry on"],
      partial: ["stop", "Stopped: step limit", "The run hit its step budget before finishing - send a message to carry on, or raise \"Max steps per run\" in Settings"],
      limit: ["x", "Stopped: usage limit reached", "Your AI usage for this window is spent; it resumes when the window resets"],
      full: ["x", "Stopped: free model at full capacity", "Every free account is full for now - pick another model, or try HORMACHUELOS Fusion (free) again later"],
      free: ["x", "Stopped: free time", "Free time could not take this run - the note under it says why"],
      failed: ["x", "Stopped: an error", "The run ended on an error - it is shown above; send a message to try again"]
    };
    const [glyph, label, title] = words[kind];
    // A sorted error keeps its card's words after the card itself is gone (a reload).
    chip.title = kind === "failed" && message.endState?.reason ? message.endState.reason : title;
    const text = document.createElement("span");
    text.textContent = label;
    chip.append(icon(glyph, 12), text);
    return chip;
  }

  /** A system notice's marker: the hairline row, or the quiet answered line. */
  private renderNotice(notice: NoticeContent): HTMLElement {
    if (notice.kind === "answered") return this.renderAnsweredNotice(notice);
    // Sign-in prompts, usage limits and the trial wall share the compaction
    // boundary's hairline marker, so the transcript keeps a single look.
    return this.renderLineNotice(notice);
  }

  /**
   * The record of the answers from a question round: a small receipt, no card.
   * A check and the outcome ("You answered", or the timed-out line) on top,
   * then each question in muted text with the chosen answer under it, so the
   * transcript reads on its own without hovering.
   */
  private renderAnsweredNotice(notice: NoticeContent): HTMLElement {
    const row = document.createElement("div");
    row.className = "answered-notice";
    const head = document.createElement("div");
    head.className = "answered-notice-head";
    head.appendChild(icon("check", 13));
    const label = document.createElement("span");
    label.textContent = notice.title;
    head.appendChild(label);
    row.appendChild(head);
    for (const pair of notice.answered ?? []) {
      const item = document.createElement("div");
      item.className = "answered-notice-pair";
      if (pair.question.trim()) {
        const asked = document.createElement("div");
        asked.className = "answered-notice-q";
        asked.textContent = pair.question.trim();
        item.appendChild(asked);
      }
      const said = document.createElement("div");
      said.className = "answered-notice-said";
      said.textContent = pair.answer;
      item.appendChild(said);
      row.appendChild(item);
    }
    return row;
  }

  /**
   * The hairline marker the compaction boundary introduced: a rule on each
   * side of one short line carrying what happened and the action that
   * resolves it. The usage-limit divider, the trial wall and the sign-in
   * prompt all ride it, so the transcript keeps a single boundary look.
   */
  private renderLineNotice(notice: NoticeContent): HTMLElement {
    const row = document.createElement("div");
    row.className = "line-notice";
    const before = document.createElement("span");
    before.className = "line-rule";
    const label = document.createElement("span");
    label.className = "line-label";
    const word = document.createElement("span");
    word.className = "line-word";
    word.textContent = notice.title;
    label.appendChild(word);
    if (notice.lines.length > 0) {
      const detail = document.createElement("span");
      detail.className = "line-detail";
      detail.textContent = `· ${notice.lines.join(" · ")}`;
      label.appendChild(detail);
    }
    if (notice.actionLabel) {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "line-action";
      action.textContent = notice.actionLabel;
      label.appendChild(action);
    }
    const details = notice.details;
    if (details) {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "line-action line-copy";
      copy.textContent = "Copy details";
      copy.title = details;
      copy.addEventListener("click", async () => {
        if (await this.writeClipboard(details)) copy.textContent = "Copied";
      });
      label.appendChild(copy);
    }
    const after = document.createElement("span");
    after.className = "line-rule";
    row.appendChild(before);
    row.appendChild(label);
    row.appendChild(after);
    return row;
  }

  /**
   * The auto-compaction boundary: a hairline rule carrying the marker, with
   * the folded briefing closed underneath until the word "Compaction" is
   * clicked. The rule parts around the label keep the transcript's own look;
   * nothing here names where the models come from.
   */
  private renderCompaction(data: NonNullable<ChatMessageView["compaction"]>): HTMLElement {
    const box = document.createElement("div");
    box.className = "compaction-box";
    const row = document.createElement("div");
    row.className = "compaction";
    const ruleBefore = document.createElement("span");
    ruleBefore.className = "compaction-rule";
    const label = document.createElement("span");
    label.className = "compaction-label";
    const word = document.createElement("button");
    word.type = "button";
    word.className = "compaction-word";
    word.textContent = "Compaction";
    label.appendChild(word);
    const counts = compactionCounts(data);
    if (counts) {
      const tally = document.createElement("span");
      tally.className = "compaction-count";
      tally.textContent = counts;
      label.appendChild(tally);
    }
    const ruleAfter = document.createElement("span");
    ruleAfter.className = "compaction-rule";
    row.appendChild(ruleBefore);
    row.appendChild(label);
    row.appendChild(ruleAfter);

    const panel = document.createElement("div");
    panel.className = "compaction-summary";
    panel.textContent = data.summary;

    const sync = (open: boolean) => {
      panel.hidden = !open;
      row.classList.toggle("open", open);
      word.setAttribute("aria-expanded", String(open));
      word.title = open ? "Hide the summary" : "Show the summary";
    };
    word.addEventListener("click", () => sync(panel.hidden));
    sync(false);

    box.appendChild(row);
    box.appendChild(panel);
    return box;
  }

  /**
   * The live activity row. It stays pinned below the newest segment for as long
   * as the reply is streaming, so a slow tool call never looks like a freeze.
   */
  private syncActivity(message: ChatMessageView) {
    if (!message.streaming) {
      this.clearPending(message);
      return;
    }
    if (!message.pendingEl) {
      const pending = document.createElement("div");
      pending.className = "assistant-pending";
      const star = message.runLook === "star";
      pending.appendChild(
        this.liveLabel(
          star ? starThinkingWord(0) : this.chatSide ? chatThinkingWord(0, Math.floor((message.startedMs ?? Date.now()) / 1000), this.chatThinkingContext(message)) : "Thinking",
          false,
          message.runAnthropic === true,
          star
        )
      );
      message.pendingEl = pending;
    }
    // A phase change restarts the seconds count; the first phase counts from
    // the run's own start, so a slow first token already shows honest seconds.
    const label = this.activityLabel(message);
    if (message.activityPhase !== label) {
      message.activitySinceMs =
        message.activityPhase === undefined ? message.startedMs ?? Date.now() : Date.now();
      message.activityPhase = label;
    }
    const word = message.pendingEl.querySelector(".think-word");
    if (word) {
      // Same string, no write: a redundant textContent swap dirties layout.
      const text = this.pendingText(message);
      if (word.textContent !== text) word.textContent = text;
      // The sheen belongs to the model phase alone; a tool run or a reconnect
      // says its own thing in plain grey.
      word.classList.toggle("think-sheen", label === "Thinking");
    }
    this.syncThinkMark(message.pendingEl, message);
    this.ensureLiveClock();
    message.pendingEl.title = message.reconnect?.reason ?? "";
    message.pendingEl.hidden = this.pendingCovered(message);
    message.pendingEl.classList.toggle("waiting", this.waiting !== null);
    // Chat side: a reconnect is news the live tool row must never hide (app.css).
    if (this.chatSide) message.pendingEl.classList.toggle("reconnect", Boolean(message.reconnect));
    // Re-appending moves the row under whichever segment just arrived, but it
    // is only worth doing when the row is not already last: a redundant move
    // still costs a layout and a paint.
    const parent = message.bodyEl;
    if (parent && parent.lastElementChild !== message.pendingEl) {
      parent.appendChild(message.pendingEl);
    }
  }

  /**
   * A live thought block already shows its own label and count, so the
   * trailing row would only duplicate it; it takes over when thinking ends. A
   * reconnect is its own news, though: the row says it even with a thought
   * still open. A thought inside a work group is in sight only while the group
   * is open; folded away, the trailing row keeps counting for it.
   */
  private pendingCovered(message: ChatMessageView): boolean {
    if (message.reconnect || this.waiting) return false;
    const segments = message.segments ?? [];
    const last = segments[segments.length - 1];
    if (last?.kind !== "thinking" || last.endedMs !== undefined) return false;
    return !last.groupId || this.groupById(message, last.groupId)?.el?.open === true;
  }

  /** "Working on it" while a tool runs, "Thinking" while the model does. */
  private activityLabel(message: ChatMessageView): string {
    // Blocked on the person: say so plainly, so a waiting run never looks idle.
    if (this.waiting === "answer") return "Waiting for your answer";
    if (this.waiting === "approval") return "Waiting for your approval";
    // A provider blip is not an error: the run is alive and will carry on by
    // itself, so the row says what is happening instead of turning red.
    if (message.reconnect) {
      return reconnectText(message.reconnect.ownKey, Math.max(1, Math.round(message.reconnect.waitMs / 1000)), message.reconnect.cause);
    }
    return this.anyRunning(message) ? "Working on it" : "Thinking";
  }

  /** True while any tool or helper of this reply is still working. */
  private anyRunning(message: ChatMessageView): boolean {
    return (message.segments ?? []).some((segment) => {
      // Tools live inside an activity group rather than the top-level list.
      if (segment.kind === "group") {
        return segment.items.some((item) => item.status === "running");
      }
      return (
        (segment.kind === "tool" || segment.kind === "subagent") &&
        segment.status === "running"
      );
    });
  }

  /** Derive context for Chat mode's opening/rotating status phrase from the prompt just sent. */
  private chatThinkingContext(message: ChatMessageView): ChatThinkingContext {
    const idx = this.messages.lastIndexOf(message);
    let prior: ChatMessageView | undefined;
    for (let i = (idx >= 0 ? idx : this.messages.length) - 1; i >= 0; i -= 1) {
      if (this.messages[i]?.role === "user") {
        prior = this.messages[i];
        break;
      }
    }
    const attachments = prior?.attachments ?? [];
    return {
      prompt: prior?.text,
      hasImage: attachments.some((item) => item.kind === "image"),
      hasFile: attachments.some((item) => item.kind !== "image"),
      hasDoc: this.docBtn?.getAttribute("aria-pressed") === "true",
      research: Boolean(message.research || prior?.research)
    };
  }

  /**
   * The live row's text: "Thinking 45s" grows while the phase lasts, and a
   * reconnect counts its own wait down. A label that never changes is what
   * reads as a frozen app, so neither of these ever sits still.
   */
  private pendingText(message: ChatMessageView): string {
    if (message.reconnect) {
      const remaining = Math.max(1, Math.ceil((message.reconnect.untilMs - Date.now()) / 1000));
      return reconnectText(message.reconnect.ownKey, remaining, message.reconnect.cause);
    }
    const label = message.activityPhase ?? "Thinking";
    const since = message.activitySinceMs ?? message.startedMs ?? Date.now();
    const word =
      label !== "Thinking"
        ? label
        : this.chatSide
          ? chatThinkingWord(this.secondsSince(since), Math.floor((message.startedMs ?? since) / 1000), this.chatThinkingContext(message))
          : message.runMax
            ? deepThinkingWord(this.secondsSince(since))
            : label;
    // The count is the run's, not the phase's: it keeps going from the start
    // until the AI is done, instead of falling back to 1s at every step.
    const seconds = this.secondsSince(message.startedMs ?? since);
    return `${word} ${formatDuration(seconds * 1000)}`;
  }

  /**
   * The live thinking block's own label, e.g. "Thinking 45s". The words follow
   * this thought; the seconds follow the whole run (`runStartedMs`), so the
   * count keeps going until the AI is done instead of restarting with every
   * new thought. A finished thought still says how long it alone took.
   */
  private thinkingLabel(startedMs: number, runMax: boolean, star = false, runStartedMs?: number, message?: ChatMessageView): string {
    const seed = Math.floor((runStartedMs ?? (startedMs > 0 ? startedMs : Date.now())) / 1000);
    const ctx = this.chatSide && !star && message ? this.chatThinkingContext(message) : undefined;
    const word = (seconds: number) =>
      star
        ? starThinkingWord(seconds)
        : this.chatSide
          ? chatThinkingWord(seconds, seed, ctx)
          : runMax
            ? deepThinkingWord(seconds)
            : "Thinking";
    if (!(startedMs > 0)) return star || runMax || this.chatSide ? word(0) : "Thinking";
    const counted = runStartedMs && runStartedMs > 0 ? Math.min(runStartedMs, startedMs) : startedMs;
    return `${word(this.secondsSince(startedMs))} ${formatDuration(this.secondsSince(counted) * 1000)}`;
  }

  private secondsSince(startedMs: number): number {
    return Math.max(1, Math.floor((Date.now() - startedMs) / 1000));
  }

  /**
   * One timer that touches only the live text, once a second. It is not
   * motion — it is the proof of life the old animations used to carry — and
   * it stops itself the moment no reply is streaming.
   */
  private ensureLiveClock() {
    if (this.liveTimer === undefined) {
      this.liveTimer = window.setInterval(() => this.tickLive(), 1000);
    }
  }

  private tickLive() {
    const active = this.messages[this.messages.length - 1];
    if (!active || active.role !== "assistant" || !active.streaming) {
      this.stopLiveClock();
      return;
    }
    // The reconnect wait is over and the next attempt is in flight. A provider
    // that answers in one piece sends nothing until it is done, so waiting for
    // the next event would leave "Reconnecting in 1s" and a paused thought
    // frozen for the whole call: the wait ends when its countdown does.
    if (active.reconnect && Date.now() >= active.reconnect.untilMs) {
      active.reconnect = undefined;
      if (this.openThinking) this.resumeThought(this.openThinking);
      // Redraw the row from scratch: its label is still the countdown's, and
      // an open thought takes the row's place again.
      this.syncActivity(active);
    }
    const word = active.pendingEl?.querySelector(".think-word");
    if (word) {
      const next = this.pendingText(active);
      if (word.textContent !== next) word.textContent = next;
      // The outage line is plain grey. syncActivity drops the sheen too, but
      // it is skipped while the reader is scrolled up, which would leave the
      // countdown shimmering white-on-white from the "Thinking" row before it.
      if (active.reconnect) word.classList.remove("think-sheen");
    }
    const segments = active.segments ?? [];
    const last = segments[segments.length - 1];
    // A thought paused by an outage holds its last count: the wait is not
    // thinking, and letting the seconds run would say that it was.
    if (
      last?.kind === "thinking" &&
      last.endedMs === undefined &&
      last.waitedFromMs === undefined &&
      last.labelEl
    ) {
      const liveWord = last.labelEl.querySelector(".think-word");
      if (liveWord) {
        const next = this.thinkingLabel(last.startedMs, active.runMax === true, active.runLook === "star", active.startedMs, active);
        if (liveWord.textContent !== next) liveWord.textContent = next;
      }
    }
    this.syncAgents(active);
    // The Chat row's seconds ride the same clock: no timer of its own to leak.
    // The countdown above is written here even while scrolled up (no
    // syncActivity then), so its reconnect mark is kept here too.
    if (this.chatSide) active.pendingEl?.classList.toggle("reconnect", Boolean(active.reconnect));
    if (this.chatSide && active.foldRow) this.paintToolRow(active, active.foldRow);
  }

  private stopLiveClock() {
    if (this.liveTimer !== undefined) {
      window.clearInterval(this.liveTimer);
      this.liveTimer = undefined;
    }
  }

  /**
   * The parallel-agents panel, for Gemini 4 Argon alone.
   *
   * Argon thinks for a while before its first word. Once the wait passes
   * `AGENTS_FIRST_AT_MS` the reply shows a handful of agents working through
   * the user's own goal, and one more joins every `AGENTS_STEP_MS` up to a
   * random handful drawn once per run. It is presentation only - no extra call
   * is made and no row reports a result (see components/parallel-agents.ts) -
   * and it folds itself the moment the model starts writing, or when the reply
   * settles, whichever comes first.
   */
  private syncAgents(message: ChatMessageView) {
    if (!message.runArgon) return;
    if (message.agentsPanel?.done) return;
    const row = message.pendingEl;
    const working = !!row && !row.hidden && !message.reconnect;
    // Once a step narration, tool group, or any other block has spawned after
    // the panel - or the model is actively writing or running a tool - the
    // opening wait is over: fold and freeze the agents immediately.
    const panel = message.agentsPanel;
    const spawnedAfter =
      !!panel && panel.el.nextElementSibling !== null && panel.el.nextElementSibling !== row;
    if (!working || !row || spawnedAfter || this.openText !== null || this.anyRunning(message)) {
      this.foldAgents(message);
      return;
    }
    if (!panel) {
      // Only spawn during the initial think before any visible narration or
      // tool card has landed in the reply.
      const hasVisibleStep = (message.segments ?? []).some(
        (segment) =>
          segment.kind !== "thinking" &&
          !(segment.kind === "group" && segment.items.length === 0)
      );
      if (hasVisibleStep) return;
      const since = message.activitySinceMs ?? message.startedMs ?? Date.now();
      if (Date.now() - since < AGENTS_FIRST_AT_MS) return;
      const seed = (message.startedMs ?? Date.now()) % 100_000;
      const goal = this.goalFor(message);
      const created = buildAgentsPanel(goal.phrase, agentCount(seed), seed, goal.creative);
      message.agentsPanel = created;
      message.agentsLastAt = Date.now();
      const host = row.parentElement ?? message.bodyEl ?? message.el;
      // Directly above the live "Thinking 12s" row - and placed once, never
      // moved. The chat re-appends that row to the end of its parent whenever a
      // segment lands; pulling the panel back under it would re-insert the
      // panel's whole subtree and restart every animation inside it, which is a
      // panel that blinks once a second.
      if (host && row.parentElement === host) row.before(created.el);
      else host?.appendChild(created.el);
      this.scrollEnd();
      return;
    }
    const now = Date.now();
    // Every second: each agent counts its own time, and a line that has stood
    // long enough trades places with the next angle, so a long wait never looks
    // parked on one sentence.
    panel.tick(now);
    if (now - (message.agentsLastAt ?? 0) < AGENTS_STEP_MS) return;
    message.agentsLastAt = now;
    if (panel.addRow()) this.scrollEnd();
  }

  private foldAgents(message: ChatMessageView) {
    message.agentsPanel?.fold();
  }

  /**
   * The user's goal in a few words, for the agents to name - and whether the
   * ask is a from-scratch build, so the panel talks in the right verbs.
   */
  private goalFor(message: ChatMessageView): { phrase: string; creative: boolean } {
    const index = this.messages.indexOf(message);
    let fallback = "";
    let fallbackCreative = false;
    for (let at = index - 1; at >= 0; at -= 1) {
      const candidate = this.messages[at];
      if (candidate.role !== "user") continue;
      const phrase = goalPhrase(candidate.text ?? "");
      if (!fallback) {
        fallback = phrase;
        fallbackCreative = creativeAsk(candidate.text ?? "");
      }
      // An image-only message has no words to name, and a one-word steer
      // ("continue", "go") is not the goal: keep looking back for the words
      // this chat is actually about.
      if (phrase !== "your request" && phrase.split(" ").length >= 3) {
        return { phrase, creative: creativeAsk(candidate.text ?? "") };
      }
    }
    return { phrase: fallback || goalPhrase(""), creative: fallbackCreative };
  }

  /** The activity word on its own; live rows carry no trailing dots. */
  private liveLabel(word = "Thinking", sheen = false, anthropic = false, star = false): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "think-live";
    // Anthropic's own thinking picture leads the word, the way the maker's
    // clients draw it. It rides the live label, so it is there while the model
    // works and gone the moment the row settles.
    const picture = this.thinkingMark(anthropic, star);
    if (picture) wrap.appendChild(picture);
    const text = document.createElement("span");
    text.className = sheen ? "think-word think-sheen" : "think-word";
    text.textContent = word;
    wrap.appendChild(text);
    return wrap;
  }

  /**
   * Anthropic's starburst belongs to the reply's maker at the start of its
   * run. A later picker change must not add or remove it mid-thought.
   */
  private thinkingMark(anthropic: boolean, star = false): SVGSVGElement | null {
    // A name labelled FABLE leads its thought row with the maker's own
    // starburst - the real Anthropic logo, in its coral. It keeps the
    // Constellation look's turn and pulse through the `star-mark` class, and it
    // is drawn larger than the maker mark the other house names wear.
    if (star) {
      const logo = mark("starburst", 18, "Thinking");
      if (!logo) return null;
      logo.classList.remove("mark");
      logo.classList.add("think-mark", "star-mark");
      return logo;
    }
    if (!anthropic) return null;
    const drawn = mark("starburst", 13, "Thinking");
    if (!drawn) return null;
    // The `mark` class belongs to the work pictures the house model walks the
    // transcript with, and the stylesheet hides that class on every model but
    // Astra - so wearing it would hide this one too, on a name that is not
    // Astra by definition. This is a maker's mark, not a work picture, so it
    // wears its own class alone and the house-model rule never reaches it.
    drawn.classList.remove("mark");
    drawn.classList.add("think-mark");
    return drawn;
  }

  /**
   * A live row is reused across phases. Keep its picture in sync with the
   * reply's starting maker, including after the picker moves to a new model.
   */
  private syncThinkMark(pending: HTMLElement, message: ChatMessageView) {
    const live = pending.querySelector(".think-live");
    if (!live) return;
    const wanted = this.thinkingMark(message.runAnthropic === true, message.runLook === "star");
    const present = live.querySelector(".think-mark");
    if (wanted && !present) live.insertBefore(wanted, live.firstChild);
    if (!wanted && present) present.remove();
  }

  /**
   * A thought row's label: its leading word is the anchor - white and bold -
   * while the seconds beside it stay the quiet grey detail. The same element
   * also carries the live "Thinking 45s", so an unchanged string is not
   * written again.
   *
   * On a name credited to Anthropic the same starburst leads the settled row
   * too, held still: the picture says whose thinking this was, and only the
   * live one moves.
   */
  private paintThoughtLabel(el: HTMLElement, text: string) {
    if (el.textContent === text) return;
    el.textContent = "";
    const reply = el.closest<HTMLElement>(".msg");
    const picture = this.thinkingMark(reply?.dataset["runAnthropic"] === "1", reply?.dataset["runLook"] === "star");
    if (picture) {
      picture.classList.add("think-mark-still");
      el.appendChild(picture);
    }
    const gap = text.indexOf(" ");
    const head = document.createElement("span");
    head.className = "thought-word";
    head.textContent = gap > 0 ? text.slice(0, gap) : text;
    el.appendChild(head);
    if (gap > 0) el.appendChild(document.createTextNode(text.slice(gap)));
  }

  /**
   * Lean work keeps every step note to one line. The newest text stretch is the
   * one still being written - it may yet be the answer - so it stays whole, and
   * each stretch before it is a step on the way and reads short. The clamp is a
   * stylesheet rule (see the `.step-note` rules under Astra); the folded row
   * lifts it, so an opened trail is never trimmed.
   */
  private markStepNotes(message: ChatMessageView) {
    const segments = message.segments ?? [];
    const texts = segments.filter(
      (segment): segment is TextSegment => segment.kind === "text"
    );
    // Words with work after them were a step on the way, not the answer: they
    // read as a note on the trail at once, the way the folded trail shows them.
    const last = texts[texts.length - 1];
    const workAfter = last
      ? segments
          .slice(segments.indexOf(last) + 1)
          .some((segment) => ["group", "tool", "thinking", "subagent"].includes(segment.kind))
      : false;
    // Once the reply settles, its answer is the stretch the fold keeps in view,
    // even when the model thought or called `done` after writing it.
    const live = message.streaming ? (workAfter ? undefined : last) : this.answerSegment(segments);
    for (const segment of texts) {
      segment.el?.classList.toggle("step-note", segment !== live);
    }
  }

  /** Three dots, the status chrome of a running tool or helper card. */
  private dotsElement(): HTMLElement {
    const dots = document.createElement("span");
    dots.className = "think-dots";
    for (let index = 0; index < 3; index += 1) dots.appendChild(document.createElement("i"));
    return dots;
  }

  private clearPending(message: ChatMessageView) {
    // The row is only torn down once the run is over; while the reply is still
    // streaming it is the thing that proves the app is alive.
    if (message.streaming) return;
    if (message.pendingEl) {
      message.pendingEl.remove();
      message.pendingEl = undefined;
    }
    // Nothing live is left in this reply, so the seconds clock can sleep with it.
    this.stopLiveClock();
  }

  private containerFor(message: ChatMessageView, parentId: string | null | undefined): HTMLElement {
    const body = message.bodyEl;
    if (!body) return this.transcript;
    if (!parentId) return body;
    const parent = (message.segments ?? []).find(
      (segment): segment is SubagentSegment =>
        segment.kind === "subagent" && segment.id === parentId
    );
    return parent?.childrenEl ?? body;
  }

  private renderSegment(message: ChatMessageView, segment: Segment) {
    // The reply's step notes are re-marked on every mount, so the newest words
    // always stay whole and everything behind them reads short.
    this.markStepNotes(message);
    // A helper's own work belongs inside its card, never in the transcript:
    // the reply body holds the parent's segments and the cards themselves.
    const container = this.containerFor(
      message,
      segment.kind === "subagent" || segment.kind === "image" || segment.kind === "group"
        ? segment.parentId
        : null
    );

    if (segment.kind === "thinking") {
      if (!segment.el) {
        const details = document.createElement("details");
        details.className = "thinking-block";
        const summary = document.createElement("summary");
        // A thought wears the brain sticker on the run's rail, like a step.
        summary.appendChild(sticker("brain"));
        const label = document.createElement("span");
        label.className = "think-label";
        summary.appendChild(label);
        // One line under the row that says the model is thinking, never what
        // about. Numbered among this reply's thoughts, from a start set by its
        // first one, so neighbouring rows differ and a reopened chat matches.
        const gist = document.createElement("span");
        gist.className = "think-gist";
        const thoughts = (message.segments ?? []).filter(
          (item): item is ThinkingSegment => item.kind === "thinking"
        );
        const first = thoughts[0] ?? segment;
        gist.textContent = this.showThoughts
          ? thoughtGist(segment.text)
          : thoughtLine(Math.floor((first.at ?? first.startedMs) / 1000) + thoughts.indexOf(segment));
        summary.appendChild(gist);
        const body = document.createElement("div");
        body.className = "thinking-body";
        // Thinking is locked shut for every model in every mode - not while it
        // thinks, not after. The row is a plain line, so it is not a control:
        // no arrow, out of the tab order, and a click (or Enter) opens nothing.
        if (this.showThoughts) {
          // A Bridge chat: the agent's own thinking opens and reads.
          details.classList.add("thoughts-open");
          body.textContent = segment.text.trimEnd();
          this.thinkingPainted.set(segment, segment.text.length);
          // A debug build (the owner's test copy) shows it open from the start.
          if (import.meta.env.DEV) details.open = true;
        } else {
          summary.tabIndex = -1;
          summary.setAttribute("aria-disabled", "true");
          summary.addEventListener("click", (event) => event.preventDefault());
          // Anything else that opens it - find-in-page expands a <details> on a
          // match, code can set `open` - is shut at once; the words are hidden
          // too, so a search never lands in them. They stay in the DOM: an empty
          // body is how a finished thought with no words is hidden (app.css).
          body.hidden = true;
          details.addEventListener("toggle", () => {
            if (details.open) details.open = false;
          });
        }
        details.appendChild(summary);
        details.appendChild(body);
        segment.el = details;
        segment.bodyEl = body;
        segment.labelEl = label;
        segment.gistEl = gist;
        // A thought that is part of a work group is one of its rows, in the
        // order it happened among the steps; an older save keeps its own row.
        const group = segment.groupId ? this.groupById(message, segment.groupId) : undefined;
        if (group?.bodyEl) {
          details.classList.add("think-row");
          details.dataset["at"] = String(segment.at ?? (segment.startedMs || Date.now()));
          placeByTime(group.bodyEl, details);
        } else {
          container.appendChild(details);
        }
        this.land(message, details);
        this.clearPending(message);
      }
      this.updateThinking(segment);
      return;
    }

    if (segment.kind === "text") {
      if (!segment.el) {
        const text = document.createElement("div");
        text.className = "assistant-text";
        segment.el = text;
        // A step note the app tucked into a work group goes back inside it.
        const group = segment.groupId ? this.groupById(message, segment.groupId) : undefined;
        if (group?.bodyEl) {
          text.classList.add("group-note");
          text.dataset["at"] = String(segment.at ?? 0);
          placeByTime(group.bodyEl, text);
        } else {
          container.appendChild(text);
        }
        this.clearPending(message);
      }
      if (message.role === "assistant") this.paintReply(segment);
      else segment.el.innerHTML = renderMarkdown(segment.text);
      return;
    }

    if (segment.kind === "group") {
      if (!segment.el) {
        const details = document.createElement("details");
        details.className = "tool-group";
        details.dataset["depth"] = String(segment.depth);
        const summary = document.createElement("summary");
        const badge = sticker(groupSticker(segment.items, undefined));
        badge.classList.add("pop");
        summary.appendChild(badge);
        segment.stickerEl = badge;
        const label = document.createElement("span");
        label.className = "tool-group-label";
        summary.appendChild(label);
        const detail = document.createElement("span");
        detail.className = "tool-group-detail";
        summary.appendChild(detail);
        const chevron = icon("chevron", 12);
        chevron.classList.add("think-chevron");
        summary.appendChild(chevron);
        const time = document.createElement("span");
        time.className = "tool-group-time";
        summary.appendChild(time);
        segment.detailEl = detail;
        segment.timeEl = time;
        const body = document.createElement("div");
        body.className = "tool-group-body";
        details.appendChild(summary);
        details.appendChild(body);
        // Groups are born collapsed: one line per burst of tool work, opened
        // only on a click. A wall of individual calls reads as noise.
        segment.el = details;
        segment.labelEl = label;
        segment.bodyEl = body;
        // Opening the group brings its live thought's own count into sight,
        // and closing it hides it again: the trailing row trades places.
        details.addEventListener("toggle", () => {
          if (message.streaming) this.syncActivity(message);
        });
        container.appendChild(details);
        this.land(message, details);
        this.clearPending(message);
        // Restored groups carry their tool cards as data, so mount them here.
        for (const item of segment.items ?? []) {
          this.mountToolCard(message, item, body);
        }
      }
      this.updateGroup(segment);
      return;
    }

    if (segment.kind === "tool") {
      this.mountToolCard(message, segment, container);
      return;
    }

    if (segment.kind === "image") {
      if (!segment.el && segment.pending) {
        const details = document.createElement("details");
        details.className = "image-block media-making";
        details.open = true;
        const summary = document.createElement("summary");
        const dots = document.createElement("span");
        dots.className = "media-dots";
        for (let index = 0; index < 4; index += 1) dots.appendChild(document.createElement("i"));
        summary.appendChild(dots);
        const label = document.createElement("span");
        label.className = "image-label";
        // One verb at a time for what the model is doing, the way a studio works.
        const verbs = segment.video ? MAKING_VIDEO_VERBS : MAKING_IMAGE_VERBS;
        let turn = 0;
        label.textContent = verbs[0];
        const timer = window.setInterval(() => {
          if (!label.isConnected) {
            window.clearInterval(timer);
            return;
          }
          // The last verb stays: a long job does not start over at the beginning.
          turn = Math.min(turn + 1, verbs.length - 1);
          if (label.textContent === verbs[turn]) return;
          label.textContent = verbs[turn];
          label.style.animation = "none";
          void label.offsetWidth;
          label.style.removeProperty("animation");
        }, 2600);
        summary.appendChild(label);
        const body = document.createElement("div");
        body.className = "image-block-body";
        const tile = document.createElement("div");
        tile.className = segment.video ? "media-skeleton video" : "media-skeleton";
        if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) twinkle(tile);
        body.appendChild(tile);
        details.appendChild(summary);
        details.appendChild(body);
        segment.el = details;
        container.appendChild(details);
        this.clearPending(message);
        return;
      }
      // A placeholder saved mid-generation has nothing to show.
      if (!segment.el && !segment.path) return;
      // Pictures the AI only looked at (video frame sheets, screenshots) share
      // one collapsed row while they come back to back - "Viewed 6 images" -
      // and open as a strip of small thumbnails. A row each, open at full
      // size, stacked a dozen sheets down the chat for one watched clip.
      if (!segment.el && !segment.keep && !segment.video) {
        this.addViewedImage(segment, container);
        this.clearPending(message);
        return;
      }
      if (!segment.el) {
        const details = document.createElement("details");
        details.className = segment.keep ? "image-block made" : "image-block";
        // Lets the reply's own copy of this picture be dropped (chat-images.ts).
        if (segment.keep) details.dataset["path"] = segment.path;
        details.open = true;
        const summary = document.createElement("summary");
        summary.appendChild(icon(segment.video ? "film" : "image", 13));
        const label = document.createElement("span");
        label.className = "image-label";
        label.textContent = segment.video
          ? "Generated a video"
          : segment.keep
            ? "Generated an image"
            : "Viewed an image";
        summary.appendChild(label);
        const chevron = icon("chevron", 12);
        chevron.classList.add("think-chevron");
        summary.appendChild(chevron);
        const body = document.createElement("div");
        body.className = "image-block-body";
        if (segment.video) {
          // The clip plays right here, with the same card attached videos use.
          body.appendChild(
            videoCard({ path: segment.path, name: fileNameFromPath(segment.path), sizeText: "" })
          );
          details.appendChild(summary);
          details.appendChild(body);
          segment.el = details;
          container.appendChild(details);
          this.clearPending(message);
          return;
        }
        const image = document.createElement("img");
        image.className = "chat-image";
        image.alt = fileNameFromPath(segment.path);
        image.hidden = true;
        const status = document.createElement("div");
        status.className = "image-status";
        status.textContent = "Loading image...";
        body.appendChild(image);
        body.appendChild(status);
        if (segment.keep) {
          const actions = document.createElement("div");
          actions.className = "image-actions";
          actions.appendChild(this.editPictureButton(segment));
          if (this.chatSide) actions.append(...this.pictureShapeButtons(segment));
          body.appendChild(actions);
        }
        details.appendChild(summary);
        details.appendChild(body);
        segment.el = details;
        segment.imgEl = image;
        segment.statusEl = status;
        container.appendChild(details);
        attachImageActions(image, () => segment.path);
        this.watchImage(segment);
        this.clearPending(message);
      }
      return;
    }

    if (segment.kind === "plan") {
      if (!segment.el) {
        const block = document.createElement("div");
        block.className = "plan-block";
        segment.el = block;
        container.appendChild(block);
        this.land(message, block);
        this.clearPending(message);
      }
      paintPlan(segment.el, segment.items, message.streaming === true);
      return;
    }

    if (segment.kind === "note") {
      if (!segment.el) {
        const note = document.createElement("div");
        note.className = "note-text";
        // No longer sent (agent.rs); older chats saved it, so it stays hidden there too.
        note.hidden = segment.text.startsWith("The plan had not moved in a while");
        segment.el = note;
        // A note about the work (a step tried again) is one of the group's rows;
        // on the Chat side it stands in the reply, since the group folds out of sight.
        const group = segment.groupId && !this.chatSide ? this.groupById(message, segment.groupId) : undefined;
        if (group?.bodyEl) {
          note.classList.add("group-note");
          note.dataset["at"] = String(segment.at ?? Date.now());
          placeByTime(group.bodyEl, note);
          this.updateGroup(group);
        } else {
          container.appendChild(note);
        }
        this.land(message, note);
        this.clearPending(message);
      }
      paintNote(segment);
      return;
    }

    if (segment.kind === "swarm") {
      if (!segment.el) {
        const block = document.createElement("details");
        block.className = "swarm-block";
        block.open = true;
        const head = document.createElement("summary");
        head.className = "swarm-head";
        const title = document.createElement("span");
        title.className = "swarm-title";
        title.append(icon("users", 15), "Helpers");
        head.appendChild(title);
        const label = document.createElement("span");
        label.className = "swarm-label";
        head.appendChild(label);
        // One small segment per helper, shaded by its status, then the run's clock.
        const bar = document.createElement("span");
        bar.className = "swarm-bar";
        head.appendChild(bar);
        const time = document.createElement("span");
        time.className = "swarm-time";
        head.appendChild(time);
        const chevron = icon("chevron", 12);
        chevron.classList.add("think-chevron");
        head.appendChild(chevron);
        // One row per helper; the helpers still waiting for a spot close the list.
        const body = document.createElement("div");
        body.className = "swarm-body";
        const bench = document.createElement("div");
        bench.className = "swarm-bench";
        body.appendChild(bench);
        block.appendChild(head);
        block.appendChild(body);
        segment.el = block;
        segment.labelEl = label;
        segment.bodyEl = body;
        segment.barEl = bar;
        segment.timeEl = time;
        segment.benchEl = bench;
        segment.helpers = [];
        // A chat opened again is already over; a live one ends with its run.
        segment.ended = !message.streaming;
        container.appendChild(block);
        this.land(message, block);
        this.clearPending(message);
      }
      this.updateSwarm(segment);
      return;
    }

    if (!segment.el) {
      // One row per helper: its status mark, its name and brief over its
      // latest words, its steps and its time; opening it shows its report,
      // then the steps behind it.
      const block = document.createElement("details");
      block.className = `subagent-block status-${segment.status}`;
      block.dataset["depth"] = String(segment.depth);
      const head = document.createElement("summary");
      head.className = "subagent-head";
      // The helper wears a name and a sticker that say what it was sent to do
      // ("Home Builder"), read off its brief; two of one name are numbered.
      const look = helperLook(segment.description);
      segment.title = uniqueHelperName(
        (message.segments ?? []).flatMap((item) =>
          item.kind === "subagent" && item !== segment && item.title ? [item.title] : []
        ),
        look.name
      );
      const row = helperRow(head, segment.title, segment.description);
      const chevron = icon("chevron", 14);
      chevron.classList.add("helper-chevron");
      head.appendChild(chevron);
      // A reopened chat counts the helper's steps from its own saved rows.
      segment.steps ??= this.helperSteps(message, segment.id);
      const body = document.createElement("div");
      body.className = "subagent-body";
      const report = document.createElement("div");
      report.className = "helper-report";
      // The steps stay folded under the report; open while it works and has none.
      const steps = document.createElement("details");
      steps.className = "helper-steps";
      steps.open = segment.status === "running";
      const stepsHead = document.createElement("summary");
      stepsHead.textContent = "Steps";
      const children = document.createElement("div");
      children.className = "subagent-children";
      steps.append(stepsHead, children);
      body.append(report, steps);
      block.appendChild(head);
      block.appendChild(body);
      segment.el = block;
      segment.childrenEl = children;
      segment.statusEl = row.status;
      segment.liveEl = row.live;
      segment.countEl = row.count;
      segment.timeEl = row.time;
      segment.reportEl = report;
      segment.stepsEl = steps;
      // The helpers of one step sit under one card; any other stands alone.
      const swarm = segment.swarm
        ? (message.segments ?? []).find(
            (item): item is SwarmSegment => item.kind === "swarm" && item.id === segment.swarm
          )
        : undefined;
      // A crew helper says which files are its own, above its report.
      const member = swarm?.members?.indexOf(segment.id) ?? -1;
      segment.owns ??= member >= 0 ? swarm?.files?.[member] : undefined;
      if (segment.owns?.length) {
        const owns = document.createElement("div");
        owns.className = "lane-owns";
        const word = document.createElement("span");
        word.textContent = "Owns";
        owns.append(
          word,
          ...segment.owns.map((path) => {
            const chip = document.createElement("code");
            chip.textContent = path;
            return chip;
          })
        );
        body.insertBefore(owns, report);
      }
      if (swarm?.bodyEl) {
        (swarm.helpers ??= []).push(segment);
        segment.swarmSegment = swarm;
        // Before the waiting helpers' rows, which always close the list.
        swarm.bodyEl.insertBefore(block, swarm.benchEl ?? null);
      } else {
        container.appendChild(block);
      }
      this.land(message, block);
      this.clearPending(message);
    }
    this.updateSubagent(segment);
  }

  private mountToolCard(
    message: ChatMessageView,
    segment: ToolSegment,
    container: HTMLElement
  ) {
    if (!segment.el) {
      const card = document.createElement("details");
      card.className = `tool-card status-${segment.status}`;
      card.dataset["depth"] = String(segment.depth);
      // Commands are drawn as "$ command" lines in one code block (app.css).
      card.dataset["tool"] = segment.name;
      segment.startedMs = performance.now();
      const summary = document.createElement("summary");
      const head = document.createElement("span");
      head.className = "tool-head";
      // Each step wears its own specific sticker (and for commands, the command's intent).
      const badge = sticker(toolSticker(segment.name, segment.args));
      badge.classList.add("pop");
      head.appendChild(badge);
      const label = document.createElement("span");
      label.className = "tool-label";
      head.appendChild(label);
      // Who is credited with this step, and only on the two names that sell
      // Fusion: a fused reply credits the Terra helper for reads and searches
      // and the picked name for the rest. Every other name keeps a plain row.
      const credit = this.toolCredit(segment, message);
      if (credit) head.appendChild(credit);
      summary.appendChild(head);
      const status = document.createElement("span");
      status.className = "tool-status";
      summary.appendChild(status);
      const cardBody = document.createElement("div");
      cardBody.className = "tool-card-body";
      const body = document.createElement("pre");
      body.className = "tool-body";
      cardBody.appendChild(body);
      card.appendChild(summary);
      card.appendChild(cardBody);
      segment.el = card;
      segment.labelEl = label;
      segment.statusEl = status;
      segment.bodyEl = body;
      card.dataset["at"] = String(segment.at ?? 0);
      placeByTime(container, card);
      this.land(message, card);
      this.clearPending(message);
    }
    this.updateToolCard(segment);
  }

  private toolCredit(segment: ToolSegment, message: ChatMessageView): HTMLElement | null {
    // A Bridge chat's steps are the user's own agent's: the house picker's model
    // (which this.activeModel still holds there) never worked them.
    if (this.bridgeSide) return null;
    const model = message.runModel || this.activeModel;
    // Sold on the Claude names that carry Fusion only (`models.ts sellsFusion`).
    if (!sellsFusion(model)) return null;
    // Read and search are the two kinds of work Fusion's hover says the helper
    // takes; every other category is the picked name's own work. With Fusion
    // off for this reply there is no helper: every step is the picked name's.
    const helper = message.runFused === true && (
      segment.name === "read_file"
      || segment.name === "grep"
      || segment.name === "glob"
      || segment.name === "list_dir");
    const creditModel = helper ? TERRA_61_MODEL : model;
    const option = findModelOption(HOUSE_PROVIDER, creditModel);
    const chip = document.createElement("span");
    chip.className = helper ? "tool-credit tool-credit-helper" : "tool-credit";
    // The name alone: the row already says what the step is doing, and the
    // company mark carries the maker. An unknown pick keeps its raw id, exactly
    // as the composer does.
    chip.textContent = option?.label ?? creditModel;
    const mark = providerMark(helper ? "OpenAI" : option?.company);
    if (mark) {
      const logo = document.createElement("span");
      logo.className = "tool-credit-mark";
      logo.innerHTML = mark;
      chip.prepend(logo);
    }
    chip.title = helper
      ? "Fusion: the Terra helper took this step's reading and searching"
      : `Worked by ${option?.label ?? creditModel}`;
    return chip;
  }

  private updateToolCard(segment: ToolSegment) {
    if (!segment.el) return;
    // A step that was working and now is not has just finished.
    if (segment.status !== "running" && segment.el.classList.contains("status-running")) {
      segment.endedAt ??= Date.now();
    }
    if (this.settleIfDone(segment)) shineRow(segment.el);
    segment.el.className = `tool-card status-${segment.status}`;
    const cardBadge = segment.el.querySelector<HTMLElement>(":scope > summary > .tool-head > .sticker");
    if (cardBadge) setSticker(cardBadge, toolSticker(segment.name, segment.args));
    if (segment.labelEl) {
      // Every mode, one shape: what the step did in plain words - "Read
      // lib.rs", a command's own description. The real command, path or
      // query is in the card body for anyone who opens it, and on hover.
      segment.labelEl.textContent = stepLabel(segment);
      const command = segment.args?.["command"];
      segment.labelEl.title = typeof command === "string" ? command : stepDetail(segment);
    }
    if (segment.statusEl) {
      segment.statusEl.textContent = "";
      if (segment.status === "running") segment.statusEl.appendChild(this.dotsElement());
    }
    // An edit that went through reads as a code review: its counts on the row,
    // its red and green lines in the body. Every other step - and a failed
    // edit, with its reason - opens to its own kind of view (step-views.ts).
    const diff = segment.name === "edit_file" && segment.status !== "error";
    paintEditCounts(segment, diff);
    if (segment.name === "web_search") {
      const badge = segment.el.querySelector<HTMLElement>(":scope > summary > .tool-head > .sticker");
      paintSiteIcons(badge, segment.status === "ok" ? resultHosts(segment.detail, SITE_ICON_ASK) : []);
    }
    if (segment.bodyEl) paintStepBody(segment.bodyEl, segment);
  }

  private settleIfDone(segment: ToolSegment | ToolGroupSegment | SubagentSegment): boolean {
    const el = segment.el;
    if (!el || segment.status === "running" || !el.classList.contains("status-running")) return false;
    const reply = el.closest<HTMLElement>(".msg");
    if (reply?.dataset["runMax"] === "1") {
      settleRow(el);
      return true;
    }
    const look = reply?.dataset["runLook"];
    if ((look === "mint" || look === "star") && "startedMs" in segment && segment.startedMs !== undefined) {
      if (performance.now() - segment.startedMs >= MINT_SETTLE_MIN_MS) settleRow(el);
    }
    return true;
  }

  private updateThinking(segment: ThinkingSegment) {
    if (!segment.el) return;
    // Thinking is locked shut: forced closed on every update, so nothing - not
    // even a stray toggle - opens it. A Bridge chat's stays as the user left it.
    if (this.showThoughts) {
      if (segment.gistEl) segment.gistEl.textContent = thoughtGist(segment.text);
    } else {
      segment.el.open = false;
    }
    if (segment.endedMs === undefined) {
      segment.el.classList.add("live");
      if (segment.labelEl) {
        segment.labelEl.textContent = "";
        const reply = segment.el.closest<HTMLElement>(".msg");
        const star = reply?.dataset["runLook"] === "star";
        const replyMessage = this.messages.find((message) => message.el === reply);
        const runStartedMs = replyMessage?.startedMs;
        segment.labelEl.appendChild(this.liveLabel(
          this.thinkingLabel(segment.startedMs, reply?.dataset["runMax"] === "1", star, runStartedMs, replyMessage),
          true,
          reply?.dataset["runAnthropic"] === "1",
          star
        ));
      }
      return;
    }
    segment.el.classList.remove("live");
    if (segment.labelEl) {
      // Only the time: the thinking itself is never quoted.
      const elapsed = Math.max(0, segment.endedMs - segment.startedMs);
      this.paintThoughtLabel(
        segment.labelEl,
        segment.startedMs > 0 ? `Thought for ${formatDuration(elapsed)}` : "Thought"
      );
    }
  }

  private updateGroup(segment: ToolGroupSegment) {
    let running: ToolSegment | undefined;
    for (const item of segment.items) {
      if (item.status === "running" && (!running || (item.at ?? 0) >= (running.at ?? 0))) running = item;
    }
    // The activity summary only ever reads as working or finished; a failed
    // call never turns the row red, so the flow always looks intact. The
    // reply's open group is the model's for as long as it stays open - thinking,
    // or between steps - and every reply closes its groups when it ends, so the
    // wait before the next thought's first words (seconds, on some gateways)
    // never reads as a finished "6.0s".
    segment.status = running || (!segment.closed && !segment.parentId) ? "running" : "ok";
    if (segment.el) {
      if (this.settleIfDone(segment)) shineRow(segment.el);
      segment.el.className = `tool-group status-${segment.status}`;
      // A debug build leaves a group open while it holds a readable thought.
      if (segment.closed && !running && !(import.meta.env.DEV && segment.el.querySelector(".thoughts-open"))) {
        segment.el.open = false;
      }
    }
    if (segment.stickerEl) setSticker(segment.stickerEl, groupSticker(segment.items, running));
    paintSiteIcons(segment.stickerEl, groupHosts(segment.items));
    if (segment.labelEl) {
      let title: string;
      if (running) {
        title = describeRunning(running);
      } else if (!segment.closed) {
        const writing = segment.liveNote ? oneLine(segment.liveNote.text) : "";
        title = writing ? `Analyzing · ${writing}` : "Analyzing";
      } else {
        title = describeGroup(segment.items);
      }
      if (segment.labelEl.textContent !== title) segment.labelEl.textContent = title;
    }
    if (segment.detailEl) paintGroupDetail(segment.detailEl, segment.items);
    if (segment.timeEl) {
      // While it works no clock stamp shows; once settled it displays completion time with elapsed duration on hover.
      let time = "";
      let elapsed = "";
      if (segment.status !== "running") {
        const stamps = segment.items.map((item) => item.endedAt ?? item.at ?? 0).filter((t) => t > 0);
        const lastEndedAt = stamps.length > 0 ? Math.max(...stamps) : 0;
        time = formatClockTime(lastEndedAt);
        elapsed = groupTime(segment.items);
      }
      if (segment.timeEl.textContent !== time) segment.timeEl.textContent = time;
      if (segment.timeEl.title !== elapsed) segment.timeEl.title = elapsed;
    }
  }

  /** A message's work group by id. */
  private groupById(message: ChatMessageView, id: string): ToolGroupSegment | undefined {
    return (message.segments ?? []).find(
      (segment): segment is ToolGroupSegment => segment.kind === "group" && segment.id === id
    );
  }

  private updateSubagentLive(segment: SubagentSegment) {
    if (!segment.liveEl) return;
    // The row's second line: the last line it wrote while it works, so
    // parallel work still reads as work; once back, its report's first line.
    const line = segment.status === "running" ? liveLine(segment.text ?? "") : reportLine(segment.summary);
    if (segment.liveEl.textContent !== line) {
      segment.liveEl.textContent = line;
      segment.liveEl.title = line;
    }
  }

  private updateSubagent(segment: SubagentSegment) {
    if (!segment.el) return;
    this.settleIfDone(segment);
    segment.el.className = `subagent-block status-${segment.status}`;
    this.paintStatus(segment);
    this.paintFigures(segment);
    if (segment.status === "running") {
      // Its time counts up while it works (ticked by laneTick).
      this.liveLanes.add(segment);
      this.laneTick();
    } else {
      this.liveLanes.delete(segment);
      // Back from work: the report leads, its steps fold away (once, so the reader may open them).
      if (segment.stepsEl?.dataset["folded"] !== "1" && segment.stepsEl) {
        segment.stepsEl.dataset["folded"] = "1";
        segment.stepsEl.open = false;
      }
    }
    this.updateSubagentLive(segment);
    if (segment.stepsEl?.firstElementChild) {
      const count = this.stepTotal(segment);
      segment.stepsEl.firstElementChild.textContent = count ? `Steps (${count})` : "Steps";
    }
    this.paintReport(segment);
    if (segment.swarmSegment) this.updateSwarm(segment.swarmSegment);
  }

  /** The tools of a helper's steps in order; the tools it used when its steps were never seen. */
  private stepNames(segment: SubagentSegment): string[] {
    return segment.steps?.length ? segment.steps : segment.toolsUsed;
  }

  /** How many steps it has taken. */
  private stepTotal(segment: SubagentSegment): number {
    return Math.max(segment.toolCalls, this.stepNames(segment).length);
  }

  /** How long it has worked, or took; empty when its start or end was never recorded. */
  private helperTime(segment: SubagentSegment): string {
    if (segment.status === "running") return elapsedLabel(segment.startedMs, undefined);
    // No end time (the app closed mid-run): no "took", rather than the time until reopening.
    return segment.endedMs === undefined ? "" : elapsedLabel(segment.startedMs, segment.endedMs);
  }

  /** The status mark: a turning ring while it works, a tick once done, a cross when stuck (app.css). */
  private paintStatus(segment: SubagentSegment) {
    const mark = segment.statusEl;
    if (!mark || mark.dataset["state"] === segment.status) return;
    mark.dataset["state"] = segment.status;
    const word = segment.status === "running" ? "Working" : segment.status === "ok" ? "Done" : "Stuck";
    mark.title = word;
    mark.setAttribute("aria-label", word);
    mark.replaceChildren(...(segment.status === "running" ? [] : [icon(segment.status === "ok" ? "check" : "x", 10)]));
  }

  /** The row's figures: its steps, then how long it has worked or took; empty (a dash, app.css) until known. */
  private paintFigures(segment: SubagentSegment) {
    const count = this.stepTotal(segment);
    if (segment.countEl && segment.countEl.dataset["count"] !== String(count)) {
      segment.countEl.dataset["count"] = String(count);
      const unit = document.createElement("small");
      unit.textContent = count === 1 ? "step" : "steps";
      segment.countEl.replaceChildren(...(count ? [String(count), unit] : []));
    }
    const time = this.helperTime(segment);
    if (segment.timeEl && segment.timeEl.textContent !== time) segment.timeEl.textContent = time;
  }

  /**
   * The helper's report under its card: the plain "In short" line in a box,
   * then the details as formatted text, folded with "Show full report" when
   * long. Drawn again only when the summary changes, so a fold stays as left.
   */
  private paintReport(segment: SubagentSegment) {
    const box = segment.reportEl;
    if (!box) return;
    const summary = segment.status === "running" ? "" : segment.summary.trim();
    if (segment.reportDrawn === summary) return;
    segment.reportDrawn = summary;
    box.replaceChildren();
    box.hidden = !summary;
    if (!summary) return;
    const { short, rest, cut } = splitReport(summary);
    if (short) {
      const lead = document.createElement("div");
      lead.className = "rep-short";
      lead.append(...this.markdownNodes(`**In short:** ${short}`));
      box.appendChild(lead);
    }
    if (rest) {
      const details = document.createElement("div");
      details.className = "rep-body assistant-text";
      details.append(...this.markdownNodes(rest));
      box.appendChild(details);
      if (reportFolds(rest)) {
        details.classList.add("folded");
        const more = document.createElement("button");
        more.type = "button";
        more.className = "rep-more";
        const label = document.createElement("span");
        label.textContent = "Show full report";
        const chevron = icon("down", 13);
        more.append(label, chevron);
        more.addEventListener("click", () => {
          const folded = details.classList.toggle("folded");
          label.textContent = folded ? "Show full report" : "Show less";
          more.classList.toggle("open", !folded);
        });
        box.appendChild(more);
      }
    }
    if (cut) {
      const note = document.createElement("p");
      note.className = "rep-note";
      note.textContent = "The helper wrote more than the app keeps - this is the start of it.";
      box.appendChild(note);
    }
  }

  /** The tools a helper's saved steps used, in order: its tool rows and the rows of its groups. */
  private helperSteps(message: ChatMessageView, id: string): string[] {
    const steps: string[] = [];
    for (const item of message.segments ?? []) {
      if (item.kind === "tool" && item.parentId === id) steps.push(item.name);
      else if (item.kind === "group" && item.parentId === id) steps.push(...item.items.map((tool) => tool.name));
    }
    return steps;
  }

  /**
   * One timer for every working lane: it ticks each second while any helper
   * works and stops when none does, or when their chat is no longer on screen.
   */
  private laneTick() {
    if (this.laneTimer !== undefined) return;
    this.laneTimer = window.setInterval(() => {
      for (const lane of this.liveLanes) {
        if (lane.status !== "running" || !lane.el?.isConnected) {
          this.liveLanes.delete(lane);
          continue;
        }
        this.paintFigures(lane);
        if (lane.swarmSegment) this.paintSwarmTime(lane.swarmSegment, false);
      }
      if (this.liveLanes.size === 0) {
        window.clearInterval(this.laneTimer);
        this.laneTimer = undefined;
      }
    }, 1000);
  }

  /**
   * The Helpers panel's line - "Helpers  3 of 6 done · 2 working · 1 waiting" -
   * and its fold: once every helper is back it reads "All 6 done" (or how many
   * got stuck) and shuts, and the reader may open it again.
   */
  private updateSwarm(swarm: SwarmSegment) {
    if (!swarm.el || !swarm.labelEl) return;
    const helpers = swarm.helpers ?? [];
    const ok = helpers.filter((helper) => helper.status === "ok").length;
    const stuck = helpers.filter((helper) => helper.status === "error").length;
    const working = helpers.length - ok - stuck;
    const total = Math.max(swarm.total, helpers.length);
    // Nothing working, and either all are back or the run ended with some never started.
    const over = working === 0 && (ok + stuck >= total || swarm.ended === true);
    const line = swarmCount({ ok, stuck, working, total }, over);
    if (swarm.labelEl.textContent !== line) swarm.labelEl.textContent = line;
    const waits = swarm.limit > 0 && total > swarm.limit;
    swarm.labelEl.title = waits ? `${swarm.limit} helpers work at a time; the rest wait for a spot.` : "";
    swarm.el.classList.toggle("swarm-over", over);
    this.paintSwarmBar(swarm, total);
    this.paintSwarmTime(swarm, over);
    this.paintBench(swarm, over || swarm.ended === true);
    if (over && !swarm.folded) {
      swarm.folded = true;
      swarm.el.open = false;
    }
  }

  /** The swarm's bar: a segment per helper in start order, shaded by its status; the ones waiting stay empty. */
  private paintSwarmBar(swarm: SwarmSegment, total: number) {
    if (!swarm.barEl) return;
    const helpers = swarm.helpers ?? [];
    while (swarm.barEl.children.length < total) swarm.barEl.appendChild(document.createElement("span"));
    [...swarm.barEl.children].forEach((piece, index) => {
      const helper = helpers[index];
      piece.className = `swarm-seg${helper ? ` status-${helper.status}` : ""}`;
    });
  }

  /** The run's clock beside the bar: how long it has gone while helpers work, then "242 steps · 2:04". */
  private paintSwarmTime(swarm: SwarmSegment, over: boolean) {
    if (!swarm.timeEl) return;
    const helpers = swarm.helpers ?? [];
    const starts = helpers.flatMap((helper) => (helper.startedMs === undefined ? [] : [helper.startedMs]));
    const start = starts.length ? Math.min(...starts) : undefined;
    let line = elapsedLabel(start);
    if (over) {
      const steps = helpers.reduce((sum, helper) => sum + this.stepTotal(helper), 0);
      // One of them without an end time (the app closed mid-run): the count alone.
      const ends = helpers.flatMap((helper) => (helper.endedMs === undefined ? [] : [helper.endedMs]));
      const took = ends.length && ends.length === helpers.length ? elapsedLabel(start, Math.max(...ends)) : "";
      line = [steps ? `${steps} ${steps === 1 ? "step" : "steps"}` : "", took].filter(Boolean).join(" · ");
    }
    if (swarm.timeEl.textContent !== line) swarm.timeEl.textContent = line;
  }

  /** The helpers that have not started yet: a row each, by the name their brief gives them, a dash for its figures. */
  private paintBench(swarm: SwarmSegment, over: boolean) {
    const bench = swarm.benchEl;
    if (!bench) return;
    const started = new Set((swarm.helpers ?? []).map((helper) => helper.id));
    const waiting = over ? [] : (swarm.members ?? []).map((id, index) => ({ id, brief: swarm.briefs?.[index] })).filter((member) => !started.has(member.id));
    const key = waiting.map((member) => member.id).join(",");
    if (bench.dataset["waiting"] === key) return;
    bench.dataset["waiting"] = key;
    if (waiting.length === 0) {
      bench.replaceChildren();
      bench.hidden = true;
      return;
    }
    const spots = swarm.limit > 0 ? ` · ${swarm.limit} run at a time` : "";
    const seats = waiting.map((member) => {
      const seat = document.createElement("div");
      seat.className = "swarm-seat";
      const row = helperRow(seat, member.brief ? helperLook(member.brief).name : "Helper", member.brief ?? "");
      row.status.title = "Waiting";
      row.status.setAttribute("aria-label", "Waiting");
      row.live.textContent = `Starts when a spot frees up${spots}`;
      return seat;
    });
    bench.replaceChildren(...seats);
    bench.hidden = false;
  }

  /**
   * Ultra's "helpers started working" line. Helper names that arrive together
   * share one line and one mark each, so a burst of parallel work reads as a
   * single friendly sentence instead of a wall of cards.
   */
  private noteHelperStart(message: ChatMessageView, name: string, anchor?: HTMLElement) {
    const burst = this.helperBurst;
    if (burst) {
      window.clearTimeout(burst.timer);
      burst.names.push(name);
      const note = helperNote(burst.names);
      burst.segment.marks = note.marks;
      burst.segment.text = note.text;
      paintNote(burst.segment);
      burst.timer = window.setTimeout(() => {
        this.helperBurst = null;
      }, 400);
      return;
    }
    const note = helperNote([name]);
    const segment: NoteSegment = { kind: "note", text: note.text, marks: note.marks };
    this.pushSegment(message, segment);
    // The line is the burst's header, so it sits above the first helper card.
    if (anchor?.parentElement && segment.el) {
      anchor.parentElement.insertBefore(segment.el, anchor);
    }
    const timer = window.setTimeout(() => {
      this.helperBurst = null;
    }, 400);
    this.helperBurst = { segment, names: [name], timer };
  }

  private pushSegment(message: ChatMessageView, segment: Segment) {
    message.segments = message.segments ?? [];
    message.segments.push(segment);
    this.renderSegment(message, segment);
    // A stretch that closed with the goal's done line loses it right here, at
    // the moment the next thing lands: the run may carry on for a while yet,
    // and the line is a signal to the app, never part of the reply.
    this.trimGoalMarker(message);
    this.foldLive(message);
    this.scrollEnd();
  }

  /** Find (or open) the activity group that owns a tool at this parent. */
  private groupFor(message: ChatMessageView, parentId: string | null): ToolGroupSegment {
    message.groups = message.groups ?? new Map();
    const key = parentId ?? "__root__";
    const existing = message.groups.get(key);
    if (existing && !existing.closed) return existing;
    const group: ToolGroupSegment = {
      kind: "group",
      id: crypto.randomUUID(),
      items: [],
      status: "running",
      depth: parentId ? 1 : 0,
      parentId,
      closed: false
    };
    message.segments = message.segments ?? [];
    message.segments.push(group);
    message.groups.set(key, group);
    this.renderSegment(message, group);
    // A tool starting closes the stretch that asked for it: that is where a
    // goal-done line written just before it leaves the screen.
    this.trimGoalMarker(message);
    return group;
  }

  /** Close every open activity group so it collapses into its summary line. */
  private closeGroups(message: ChatMessageView, except?: ToolGroupSegment) {
    // A reply that has ended stops showing a step as being worked on.
    if (!message.streaming) {
      for (const segment of message.segments ?? []) {
        if (segment.kind === "plan" && segment.el) paintPlan(segment.el, segment.items, false);
      }
    }
    if (!message.groups) return;
    for (const group of message.groups.values()) {
      if (group === except) continue;
      group.closed = true;
      this.updateGroup(group);
      if (group.el && !group.items.some((item) => item.status === "running")) {
        group.el.open = false;
      }
    }
  }

  /**
   * A reply's work trail - thinking, tool activity, subagents, images, notes -
   * folds into one collapsed "Thought for 45s" row, so the conversation reads
   * as answers instead of machinery; opening the row opens everything inside
   * it at once. What may go in it, and when, is `foldable`'s call - it differs
   * by mode and by whether the reply has settled. The row, once made, is
   * topped up whenever anything lands after it (a `done` card, a late note).
   */
  private foldWork(message: ChatMessageView, settled = false): boolean {
    const body = message.bodyEl;
    if (!body) return false;
    const segments = message.segments ?? [];
    const answer = this.answerSegment(segments);
    const work = segments.filter(
      (segment): segment is Segment & { el: HTMLElement } =>
        segment.el !== undefined &&
        segment.el.parentElement === body &&
        this.foldable(message, segment, answer, settled)
    );
    // A plain answer has no trail: it keeps its "worked for" line instead. The
    // row, once it exists, takes on whatever work lands later. A Chat-side
    // reply gets its row with its first step, never for thinking alone.
    const row =
      message.foldRow ??
      (work.length > 0 && (!this.chatSide || this.rootSteps(message).length > 0)
        ? this.createFoldRow(message, work[0].el)
        : undefined);
    if (!row) return false;
    // Pictures that share a "Viewed N images" row move with it once.
    for (const el of new Set(work.map((segment) => segment.el))) {
      row.body.appendChild(el);
    }
    // Chat side: words a step came after folded live as a step note; once the
    // reply settles, its answer and any words longer than a narration line
    // (`foldable`) go back to the reply, below the row, in the order written.
    if (this.chatSide && settled) {
      segments.forEach((segment, index) => {
        if (!segment.el || segment.el.parentElement !== row.body || this.foldable(message, segment, answer, true)) return;
        const later = segments.slice(index + 1).find((next) => next.el?.parentElement === body);
        body.insertBefore(segment.el, later?.el ?? null);
      });
    }
    if (this.chatSide) this.paintToolRow(message, row);
    else {
      const label = this.foldLabel(message);
      if (row.label.textContent !== label) row.label.textContent = label;
    }
    row.el.dataset["end"] = message.streaming ? "live" : (message.endState?.kind ?? "done");
    // A debug build keeps readable thinking a click away: every thought in the
    // row, and each group around it, stays open. The row itself still folds,
    // so the run tucks away under "Worked for" like in a released build.
    if (import.meta.env.DEV) {
      for (const thought of row.body.querySelectorAll<HTMLDetailsElement>("details.thoughts-open")) {
        for (let fold: HTMLDetailsElement | null = thought; fold && fold !== row.el; fold = fold.parentElement?.closest("details") ?? null) {
          fold.open = true;
        }
      }
    }
    return true;
  }

  /**
   * What the work fold may hide, and when.
   *
   * While a run is live, it stays on screen as it happens - in Auto, Ultra,
   * Fast and Agentic alike: step narration, thinking and every tool row keep
   * their place, so a finished tool row never vanishes under the next line of
   * narration.
   *
   * The moment the reply settles, every mode tucks the whole run away at once -
   * machinery and step narration alike, everything but the closing answer -
   * leaving one "Thought for Xs" row over a clean answer.
   *
   * Lean work - the house model at its top effort - is the one exception live:
   * its machinery folds as it goes, and its step notes run a line at a time.
   */
  private foldable(
    message: ChatMessageView,
    segment: Segment,
    answer: Segment | undefined,
    settled: boolean
  ): boolean {
    // A picture the AI made is the answer the user asked for, not part of
    // the work: it stays in view when the steps fold away.
    if (segment.kind === "image" && segment.keep) return false;
    // The checklist stays in view while the run works; once the reply has
    // settled it folds away with the rest of the work, under "Worked for".
    if (segment.kind === "plan") return settled;
    // The Chat side folds steps, thoughts and step notes into its one row, live
    // too; notices and every answer the reader saw stay out (foldsIntoRow).
    // A settled reply's answer stays out even when a step followed it.
    if (this.chatSide) {
      const segments = message.segments ?? [];
      return foldsIntoRow(segments, segments.indexOf(segment), settled) && !(settled && segment === answer);
    }
    if (settled) return segment.kind !== "text" || segment !== answer;
    if (segment.kind === "text") return false;
    return message.runLean === true && !(this.ultra || this.fast || this.agentic);
  }

  /** The reply's closing words: its last text stretch with anything in it. */
  private answerSegment(segments: Segment[]): Segment | undefined {
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      const segment = segments[index];
      // A note tucked into a work group is a step on the way, never the answer.
      if (segment.kind === "text" && !segment.groupId && segment.text.trim()) return segment;
    }
    return undefined;
  }

  /** The row that holds the folded work, opened over the first thing it hid. */
  private createFoldRow(message: ChatMessageView, before: HTMLElement): FoldRow {
    const details = document.createElement("details");
    details.className = "run-thought";
    const summary = document.createElement("summary");
    const label = document.createElement("span");
    label.className = "run-thought-label";
    summary.appendChild(label);
    const chevron = icon("chevron", 12);
    chevron.classList.add("think-chevron");
    summary.appendChild(chevron);
    const workBody = document.createElement("div");
    workBody.className = "run-thought-body";
    details.appendChild(summary);
    details.appendChild(workBody);
    // The Chat side's row: the step, the AI's note and the time on its line; opened, one plain line per step (paintToolRow). The steps'
    // own cards fold into the body out of sight (app.css .tool-row).
    let steps: HTMLElement | undefined;
    if (this.chatSide) {
      details.classList.add("tool-row");
      for (const part of ["lead", "note", "tail"]) {
        label.appendChild(document.createElement("span")).className = `tool-row-${part}`;
      }
      steps = details.appendChild(document.createElement("div"));
      steps.className = "tool-row-steps";
    }
    // The row takes the place of the first thing it hides, so the folded work
    // still reads where it happened.
    message.bodyEl?.insertBefore(details, before);
    details.addEventListener("toggle", () => {
      if (details.open) return;
      for (const inner of workBody.querySelectorAll("details")) inner.open = false;
    });
    const row: FoldRow = { el: details, body: workBody, label, steps };
    message.foldRow = row;
    return row;
  }

  /** The reply's own steps, in order (a helper's are its own). */
  private rootSteps(message: ChatMessageView): ToolSegment[] {
    return (message.segments ?? []).flatMap((segment) => this.ownSteps(segment));
  }

  /** One part's own steps: a group's, or the tool itself. */
  private ownSteps(segment: Segment): ToolSegment[] {
    return segment.kind === "group" && !segment.parentId
      ? segment.items
      : segment.kind === "tool" && !segment.parentId
        ? [segment]
        : [];
  }

  /** A Chat-side Research reply: its lead called `research_plan`, so its helpers are the report's readers. */
  private isResearchRun(message: ChatMessageView): boolean {
    return this.chatSide && this.rootSteps(message).some((step) => step.name === "research_plan");
  }

  /** The Chat side folds as it goes: each step joins its one row as it lands. */
  private foldLive(message: ChatMessageView) {
    if (this.chatSide && message.streaming) this.foldWork(message);
  }

  /**
   * The Chat side's one-line row, repainted on every update and each second
   * while live (tickLive): the step being taken (shining), the AI's latest
   * step note, "12s"; then "Completed in 28s". Opened, the notes and one line
   * per run of steps.
   */
  private paintToolRow(message: ChatMessageView, row: FoldRow) {
    const steps = this.rootSteps(message);
    const current = steps[steps.length - 1];
    const notes = (message.segments ?? []).filter(
      (segment): segment is TextSegment =>
        segment.kind === "text" && !!segment.el && row.body.contains(segment.el) && segment.text.trim() !== ""
    );
    const started = message.startedMs ?? 0;
    const end = message.endState?.kind;
    const parts = rowLabel({
      live: message.streaming === true,
      current: current && chatStepLabel(current.name, current.args ?? {}),
      note: stepNote(notes[notes.length - 1]?.text ?? ""),
      ms: started > 0 ? (message.endedMs ?? Date.now()) - started : 0,
      // Every way a run stops short (stopped, cut at the step or plan limit) reads "Stopped".
      end: end === "failed" ? "failed" : end && end !== "done" ? "stopped" : "done"
    });
    const [lead, note, tail] = Array.from(row.label.children);
    for (const [el, words] of [[lead, parts.lead], [note, parts.note], [tail, parts.tail]] as const) {
      if (el && el.textContent !== words) el.textContent = words;
    }
    const list = row.steps;
    if (!list) return;
    // Open while the run works, so its notes and steps read as they land;
    // folded, every stretch inside too, once it ends. A reply that had ended
    // before it was shown stays folded, and the reader's own clicks during a
    // run are left alone.
    const live = message.streaming === true;
    if (live && !row.el.dataset["shown"]) {
      row.el.dataset["shown"] = "live";
      row.el.open = true;
    } else if (!live && row.el.dataset["shown"] === "live") {
      row.el.dataset["shown"] = "done";
      row.el.open = false;
      for (const run of list.querySelectorAll("details")) run.open = false;
    }
    // Opened: each folded step note whole, and between notes one line per run
    // of steps ("Looked in a folder, read 4 files") that opens to its steps,
    // so no word the row folded is out of reach and the list stays short.
    type RowIn = Parameters<typeof stepRuns>[0][number];
    const lines = (message.segments ?? []).flatMap<RowIn>((segment) =>
      segment.kind === "text"
        ? notes.includes(segment)
          ? [{ state: "note", words: segment.text.trim() }]
          : []
        : segment.kind === "subagent"
          ? [] // a Research helper's line is built below
          : this.ownSteps(segment).map((step) => {
              const rawState = stepMark(step);
              const state =
                (step.name === "web_search" || step.name === "read_page") && rawState === "failed"
                  ? "done"
                  : rawState;
              return {
                state,
                tool: step.name,
                words: chatStepLabel(step.name, step.args ?? {}),
                // A finished web search shows the sites it found, as Code does (groupHosts).
                hosts: step.name === "web_search" && step.status === "ok" ? resultHosts(step.detail, SITE_ICON_ASK) : []
              };
            })
    );
    // A Research run: one line per planned section under the outline step, from
    // the moment the outline is known - "waiting" until its helper starts, then
    // the pages that helper has read. Their own steps and notes stay out.
    if (this.isResearchRun(message)) {
      const plan = steps.filter((step) => step.name === "research_plan" && step.status !== "error").pop();
      const pagesOf = (helper: SubagentSegment) =>
        (message.segments ?? []).reduce(
          (total, part) =>
            total +
            (part.kind === "group" && part.parentId === helper.id
              ? part.items.filter((item) => item.name === "read_page" && item.status === "ok").length
              : 0),
          0
        );
      const started = (message.segments ?? []).flatMap((segment) => {
        if (segment.kind !== "subagent" || !segment.description.trim()) return [];
        const rawState = stepMark(segment);
        return [{
          heading: segment.description,
          state: rawState === "failed" ? "done" as const : rawState,
          pages: pagesOf(segment)
        }];
      });
      const at = lines.map((line) => line.tool).lastIndexOf("research_plan");
      lines.splice(
        at < 0 ? lines.length : at + 1,
        0,
        ...helperLines(plannedSections(plan?.args ?? {}), started, message.streaming === true && plan?.status === "running")
      );
    }
    const key = JSON.stringify(lines);
    if (list.dataset["key"] === key) return;
    list.dataset["key"] = key;
    // Runs only ever grow at the end, so a run keeps its place through the
    // repaint a new step brings. Every run starts folded, the one being
    // worked on too; one the reader opens stays open until the reply ends.
    const before = Array.from(list.children);
    const marks = { running: ["", "Working"], done: ["check", "Done"], failed: ["x", "Failed"], stopped: ["stop", "Stopped"], waiting: ["", "Waiting"] };
    const stepLine = (line: HTMLElement, state: StepState | "waiting", words: string, hosts: string[]) => {
      line.classList.add("tool-row-step", `is-${state}`);
      const [glyph, said] = marks[state];
      // The mark is for screen readers only; app.css shows the state in the words.
      const mark = glyph ? icon(glyph, 11) : document.createElement("span");
      mark.classList.add("tool-row-mark");
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", said);
      const text = document.createElement("span");
      text.className = "tool-row-step-words";
      text.textContent = words;
      line.append(mark, text);
      // The sites' logos go just before the words.
      paintSiteIcons(mark, hosts);
      return line;
    };
    const runs = stepRuns(lines);
    // The newest run's line shines while the reply works (app.css).
    const latest = runs.map((line) => line.kind).lastIndexOf("run");
    list.replaceChildren(
      ...runs.map((line, index) => {
        if (line.kind === "note") {
          const said = document.createElement("div");
          said.className = "tool-row-said";
          said.textContent = line.words;
          return said;
        }
        if (line.kind === "helper") {
          // A Research helper: its section's heading, the pages it has read at the end.
          const helper = stepLine(document.createElement("div"), line.state, line.words, []);
          helper.classList.add("tool-row-helper");
          const pages = helper.appendChild(document.createElement("span"));
          pages.className = "tool-row-helper-pages";
          pages.textContent = line.pages;
          return helper;
        }
        const [only] = line.steps;
        if (line.steps.length === 1) {
          const single = stepLine(document.createElement("div"), only.state, only.words, only.hosts);
          single.classList.toggle("is-latest", index === latest);
          return single;
        }
        const states = line.steps.map((step) => step.state);
        const failed = states.filter((state) => state === "failed").length;
        const run = document.createElement("details");
        run.className = "tool-row-run";
        const was = before[index];
        run.open = was instanceof HTMLDetailsElement && was.open;
        const summary = stepLine(
          document.createElement("summary"),
          runMark(states),
          runSummary(line.steps.map((step) => step.tool)) + (failed > 0 && failed < states.length ? ` · ${failed} failed` : ""),
          runHosts(line.steps, SITE_ICON_ASK)
        );
        summary.classList.toggle("is-latest", index === latest);
        const chevron = icon("chevron", 11);
        chevron.classList.add("tool-row-run-chevron");
        summary.appendChild(chevron);
        const steps = document.createElement("div");
        steps.className = "tool-row-run-steps";
        steps.append(...line.steps.map((step) => stepLine(document.createElement("div"), step.state, step.words, step.hosts)));
        run.append(summary, steps);
        return run;
      })
    );
  }

  /**
   * The whole reply's work fold row: "Worked for 11m 7s" once finished,
   * "Stopped after 40s" or "Failed after 12s" when cut short, and
   * "Working for 18s" while live work folds as it goes.
   */
  private foldLabel(message: ChatMessageView): string {
    const started = message.startedMs ?? 0;
    const ended = message.endedMs ?? Date.now();
    const live = message.streaming === true;
    const end = message.endState?.kind;
    const stopped = end === "stopped" || end === "partial" || end === "limit" || end === "full" || end === "free";
    // No clock means no duration to tell; the row stays plain instead of
    // inventing one from the moment the thread happened to be opened.
    if (!(started > 0 && ended >= started)) {
      return live ? "Working" : stopped ? "Stopped" : end === "failed" ? "Failed" : "Worked";
    }
    const took = formatDuration(ended - started);
    if (live) return `Working for ${took}`;
    if (stopped) return `Stopped after ${took}`;
    if (end === "failed") return `Failed after ${took}`;
    return `Worked for ${took}`;
  }

  /**
   * Nothing may keep spinning once the run is over: a tool interrupted by a
   * stop or an error would otherwise show its "running" wave forever.
   */
  private settleRunning(message: ChatMessageView, label: string) {
    for (const segment of message.segments ?? []) {
      if (segment.kind === "group") {
        for (const item of segment.items) {
          if (item.status !== "running") continue;
          // Chat side: cut short, not done - its row line gets no tick (stepMark).
          if (this.chatSide) item.stopped = true;
          item.status = "ok";
          item.summary = item.summary || label;
          this.updateToolCard(item);
        }
        this.updateGroup(segment);
      } else if (segment.kind === "subagent" && segment.status === "running") {
        segment.status = "ok";
        segment.summary = segment.summary || label;
        segment.endedMs ??= Date.now();
        this.updateSubagent(segment);
      } else if (segment.kind === "swarm") {
        segment.ended = true;
        this.updateSwarm(segment);
      }
    }
  }

  /**
   * The closing summary of a run. A model that ends by calling `done`, or one
   * cut off by the step budget, may never stream this text, so the completion
   * event carries it and we render it here as the final answer - but only when
   * the reply does not already end with words of its own. `done` usually
   * paraphrases the answer the model just streamed, and adding that recap as a
   * fresh block buries the real summary under a shorter repeat.
   */
  private appendSummary(message: ChatMessageView, summary: string) {
    const text = (summary ?? "").trim();
    if (!text) return;
    const segments = message.segments ?? [];
    const streamed = segments
      .filter((segment): segment is TextSegment => segment.kind === "text")
      .map((segment) => segment.text)
      .join("\n\n");
    const flatten = (value: string) => value.trim().replace(/\s+/g, " ");
    const answer = flatten(streamed);
    const closing = flatten(text);
    // A reply that already ends with this text would only be repeated.
    if (answer && (answer === closing || answer.endsWith(closing))) return;
    // The model's own closing words are the answer: when it already wrote more
    // than this recap, the recap is a repeat and stays out of the transcript.
    const lastText = [...segments]
      .reverse()
      .find(
        (segment): segment is TextSegment =>
          segment.kind === "text" && !segment.groupId && segment.text.trim().length > 0
      );
    if (lastText && flatten(lastText.text).length >= closing.length) return;
    const segment: TextSegment = { kind: "text", text };
    this.openText = null;
    this.pushSegment(message, segment);
  }

  private pushTool(message: ChatMessageView, segment: ToolSegment) {
    segment.at = segment.at ?? Date.now();
    if (!segment.parentId) {
      message.stepsSinceNote = (message.stepsSinceNote ?? 0) + 1;
      message.stepsTaken = (message.stepsTaken ?? 0) + 1;
      const surface = mutationSurface(segment.name, segment.args);
      if (surface) {
        (message.mutatedSurfaces ??= new Set()).add(surface);
      } else if ((message.mutatedSurfaces?.size ?? 0) > 0 && isVerificationTool(segment.name, segment.args)) {
        message.verifiedAfterChange = true;
      }
    }
    const group = this.groupFor(message, segment.parentId);
    group.items.push(segment);
    const container = group.bodyEl ?? this.containerFor(message, segment.parentId);
    this.mountToolCard(message, segment, container);
    this.updateGroup(group);
    this.foldLive(message);
    this.scrollEnd();
  }

  private openTextFor(message: ChatMessageView): TextSegment {
    if (this.openText) return this.openText;
    if (message.pendingNote) this.settleNote(message, true);
    const segment: TextSegment = { kind: "text", text: "", at: Date.now() };
    // Starting the answer or a step note ends the thought and finishes the
    // opening agents panel, so both collapse with their duration.
    this.closeThinking();
    this.foldAgents(message);
    const open = this.openRootGroup(message);
    if (open) {
      // Words after a stretch of work: a step note, or a real message. Which
      // one is decided as it is written and when the next thing happens
      // (`promoteIfImportant`, `settleNote`). The group stays open meanwhile.
      message.pendingNote = segment;
      this.closeGroups(message, open);
    } else {
      // Words before any work stand on their own: the reply's opening note.
      this.countShownNote(message, segment);
      this.closeGroups(message);
    }
    this.openText = segment;
    this.pushSegment(message, segment);
    // A note that is not sure to stand starts inside its group, read live on
    // the group's line, and steps out only once it proves important - so a
    // line never shows and then vanishes into the group. The reply's first
    // note always stands, so it shows where it is written.
    // Chat side: never tucked, so the answer always streams in view; a note
    // folds into the row once the next step lands (`foldable`).
    if (open && (message.notesShown ?? 0) > 0 && !this.chatSide && !this.notesStandOut) this.tuckNote(segment, open);
    // New words start streaming: only lean work tucks its machinery away at
    // this instant (see `foldable`); every other mode folds once the run ends.
    this.foldWork(message);
    return segment;
  }

  private openThinkingFor(message: ChatMessageView): ThinkingSegment {
    if (this.openThinking) return this.openThinking;
    // The clock starts where the model was handed the turn, not where its first
    // words happen to arrive: a slow or buffered first token would otherwise
    // report "1s" for a wait the reader watched for ten. One handoff funds one
    // stretch - anything streaming in between means the next one is its own.
    const startedMs = message.thinkFromMs ?? Date.now();
    message.thinkFromMs = undefined;
    // Only one thought is ever live. A thought left open by anything else - a
    // reload that restored it mid-run, a reply that ended without closing it -
    // is finished here, or it kept counting ("Going deeper 50s") in the middle
    // of the list while the new steps landed below it.
    for (const stale of message.segments ?? []) {
      if (stale.kind === "thinking" && stale.endedMs === undefined) {
        stale.endedMs = stale.lastTextMs ?? Date.now();
        this.updateThinking(stale);
      }
    }
    // The wire interleaves reasoning and narration mid-sentence, so a thought
    // that paused only for a few words is the same thought: reopen it where it
    // already stands and leave the note open to keep growing - rather than
    // shredding one narration across a ladder of "Thought for 1s" rows. Only a
    // tool step or the answer settling in between makes a new one. Argon only:
    // every other model keeps one row per thought, with its narration between.
    for (const segment of message.runArgon ? [...(message.segments ?? [])].reverse() : []) {
      if (segment.kind === "thinking") {
        segment.endedMs = undefined;
        this.openThinking = segment;
        this.updateThinking(segment);
        this.syncActivity(message);
        return segment;
      }
      if (segment.kind !== "text" && segment.kind !== "note") break;
    }
    const segment: ThinkingSegment = {
      kind: "thinking",
      text: "",
      startedMs,
      at: Date.now()
    };
    if (message.pendingNote?.groupId) {
      // Keep a tucked note pending across intervening thinking so the upcoming
      // tool call still sees it (e.g. reasoning right before a migration or edit).
      const pendingGroup = this.groupById(message, message.pendingNote.groupId);
      if (pendingGroup) pendingGroup.liveNote = undefined;
    } else {
      this.settleNote(message, true);
    }
    this.openText = null;
    // Thinking is part of the work, not a break in it: the thought joins the
    // open work group (or starts one) as a "Think" row, and the group goes on
    // through the steps that follow. Only words to the reader end a group.
    const group = this.groupFor(message, null);
    segment.groupId = group.id;
    this.openThinking = segment;
    this.pushSegment(message, segment);
    this.updateGroup(group);
    // The trailing row hands its count to this thought if the group is open.
    this.syncActivity(message);
    return segment;
  }

  /**
   * Remove the tail a thrown-away reply streamed in: so many units off the
   * newest text block and the newest thought. The blocks themselves stay, so
   * the retry's words land where these were.
   */
  private takeBackStream(message: ChatMessageView, textUnits: number, reasoningUnits: number) {
    const segments = message.segments ?? [];
    const lastOf = <K extends Segment["kind"]>(kind: K) =>
      [...segments].reverse().find((segment) => segment.kind === kind) as
        | Extract<Segment, { kind: K }>
        | undefined;
    const text = lastOf("text");
    if (text && textUnits > 0) {
      const cut = Math.min(textUnits, text.text.length);
      text.text = text.text.slice(0, text.text.length - cut);
      message.text = message.text.slice(0, Math.max(0, message.text.length - cut));
      this.dirtyText.add(text);
    }
    const thought = lastOf("thinking");
    if (thought && reasoningUnits > 0) {
      const cut = Math.min(reasoningUnits, thought.text.length);
      thought.text = thought.text.slice(0, thought.text.length - cut);
      this.thinkingPainted.delete(thought);
      this.dirtyThinking.add(thought);
    }
    // Painted now, not on the next stream frame: that frame waits while the
    // reader is scrolled up, and the looped words must not linger meanwhile.
    this.flushStream();
  }

  /** The reply's work group that is still taking steps, if any. */
  private openRootGroup(message: ChatMessageView): ToolGroupSegment | undefined {
    const group = message.groups?.get("__root__");
    return group && !group.closed ? group : undefined;
  }

  /**
   * Judge the words written after a stretch of work, now that the next thing
   * is happening (`step-narration.ts`, `noteMayStand`). Only the opening note,
   * the transition before the first mutation, phase pivots, and well-spaced
   * non-filler milestones stand outside their group; the rest stay tucked
   * inside and the group carries on. A note that stands ends its group.
   */
  private settleNote(message: ChatMessageView, mayFold: boolean, nextTool?: string, nextArgs?: unknown) {
    const note = message.pendingNote;
    if (!note) return;
    message.pendingNote = undefined;
    const group = note.groupId ? this.groupById(message, note.groupId) : undefined;
    if (group) group.liveNote = undefined;
    const words = note.text.trim();
    if (note.groupId) {
      if (!mayFold || noteMayStand(words, this.noteContext(message, nextTool, nextArgs, false))) {
        this.promoteNote(message, note);
      }
    }
    if (note.groupId) {
      if (group) this.updateGroup(group);
      return;
    }
    if (words.length > 0) this.countShownNote(message, note);
    this.closeGroups(message);
  }

  /** A note now stands on its own: the next one is spaced from it. */
  private countShownNote(message: ChatMessageView, note: TextSegment) {
    message.notesShown = (message.notesShown ?? 0) + 1;
    message.stepsSinceNote = 0;
    message.lastNote = note;
    message.lastNoteMs = Date.now();
  }

  private noteContext(
    message: ChatMessageView,
    nextTool?: string,
    nextArgs?: unknown,
    streaming = false
  ): StepNoteContext {
    const now = Date.now();
    return {
      shown: message.notesShown ?? 0,
      runMs: now - (message.startedMs ?? now),
      stepsSinceNote: message.stepsSinceNote ?? 0,
      elapsedSinceLastMs: now - (message.lastNoteMs ?? message.startedMs ?? now),
      mutatedSurfaces: message.mutatedSurfaces,
      verifiedAfterChange: message.verifiedAfterChange,
      planCreated: message.planCreated,
      previous: message.lastNote?.text,
      nextTool,
      nextArgs,
      streaming
    };
  }

  /**
   * A note being written inside its group steps out the moment it proves
   * itself: substantial - which is also what a streaming answer looks like,
   * so the answer is never written out of sight - or important enough to take
   * one of the few places. Once out it stays out.
   */
  private promoteIfImportant(message: ChatMessageView, note: TextSegment) {
    const words = note.text.trim();
    // A long, message-shaped note may skip the count and the anti-filler test -
    // that is also how a streaming answer looks - but not the spacing: two
    // paragraphs a few seconds after the last note stay tucked, and the answer
    // steps out when the run ends either way (`releaseNote`).
    const ctx = this.noteContext(message, undefined, undefined, true);
    const substantial = substantialNote(words) && spacedFromLastNote(ctx, words);
    if (substantial || noteMayStand(words, ctx)) {
      this.promoteNote(message, note);
      return;
    }
    const group = note.groupId ? this.groupById(message, note.groupId) : undefined;
    if (group) {
      const now = Date.now();
      if (group.paintedMs === undefined || now - group.paintedMs >= 250) {
        group.paintedMs = now;
        this.updateGroup(group);
      }
    }
  }

  /** Start a note inside its group, as one of its rows. */
  private tuckNote(note: TextSegment, group: ToolGroupSegment) {
    if (!note.el || !group.bodyEl) return;
    note.groupId = group.id;
    group.liveNote = note;
    note.el.classList.add("group-note");
    note.el.dataset["at"] = String(note.at ?? Date.now());
    placeByTime(group.bodyEl, note.el);
    this.updateGroup(group);
  }

  /** Bring a tucked note out to stand on its own, after its group. */
  private promoteNote(message: ChatMessageView, note: TextSegment) {
    const group = note.groupId ? this.groupById(message, note.groupId) : undefined;
    if (group) group.liveNote = undefined;
    note.groupId = undefined;
    if (note.el) {
      note.el.classList.remove("group-note");
      this.containerFor(message, null).appendChild(note.el);
    }
    // A note that stands ends the stretch of work before it: the group's line
    // turns into its summary now, not when the next step or the run's end
    // happens to come.
    this.closeGroups(message);
  }

  /** The run ended: words still waiting are its answer, so they stand. */
  private releaseNote(message: ChatMessageView) {
    const note = message.pendingNote;
    message.pendingNote = undefined;
    if (note?.groupId) this.promoteNote(message, note);
  }

  /** The group line follows a streaming thought, a few times a second at most. */
  private followThought(message: ChatMessageView, segment: ThinkingSegment) {
    if (!segment.groupId) return;
    const group = this.groupById(message, segment.groupId);
    if (!group) return;
    const now = Date.now();
    if (group.paintedMs !== undefined && now - group.paintedMs < 250) return;
    group.paintedMs = now;
    this.updateGroup(group);
  }

  private closeThinking() {
    const segment = this.openThinking;
    if (!segment) return;
    this.resumeThought(segment);
    segment.endedMs = segment.endedMs ?? Date.now();
    this.openThinking = null;
    this.updateThinking(segment);
  }

  /**
   * Time spent waiting out a provider outage is not thinking: it is added to
   * when the stretch started, so the duration counts the model's own work.
   */
  private resumeThought(segment: ThinkingSegment) {
    if (segment.waitedFromMs === undefined) return;
    segment.startedMs += Date.now() - segment.waitedFromMs;
    segment.waitedFromMs = undefined;
  }

  private findTool(message: ChatMessageView, id: string): ToolSegment | undefined {
    for (const segment of message.segments ?? []) {
      if (segment.kind === "tool" && segment.id === id) return segment;
      if (segment.kind === "group") {
        const hit = segment.items.find((item) => item.id === id);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  /** The reply that owns a tool card, found back through any later notices. */
  /** Draw the reply's checklist, or update the one it already has. */
  private showPlan(message: ChatMessageView, items: PlanItem[]) {
    const existing = message.segments?.find((segment): segment is PlanSegment => segment.kind === "plan");
    if (existing) {
      existing.items = items;
      if (existing.el) paintPlan(existing.el, items, message.streaming === true);
      return;
    }
    this.closeThinking();
    this.settleNote(message, true, "update_plan");
    message.planCreated = true;
    this.openText = null;
    this.pushSegment(message, { kind: "plan", id: crypto.randomUUID(), items });
  }

  private findToolMessage(
    id: string
  ): { message: ChatMessageView; segment: ToolSegment } | undefined {
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const message = this.messages[index];
      const segment = this.findTool(message, id);
      if (segment) return { message, segment };
    }
    return undefined;
  }

  private findSubagent(message: ChatMessageView, id: string): SubagentSegment | undefined {
    return (message.segments ?? []).find(
      (segment): segment is SubagentSegment =>
        segment.kind === "subagent" && segment.id === id
    );
  }

  /** The reply that owns a helper card, found back through any later notices. */
  private findSubagentMessage(id: string): SubagentSegment | undefined {
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const segment = this.findSubagent(this.messages[index], id);
      if (segment) return segment;
    }
    return undefined;
  }

  private groupOfTool(message: ChatMessageView, segment: ToolSegment): ToolGroupSegment | undefined {
    for (const candidate of message.groups?.values() ?? []) {
      if (candidate.items.includes(segment)) return candidate;
    }
    return undefined;
  }

  /**
   * Tools that produce a real image - a screenshot, or a video's contact
   * sheet - embed it in the conversation. The image becomes its own small
   * preview block rather than being buried in the tool card, which is what
   * makes it readable at a glance, and it is also what the model was shown.
   */
  /** A generation that failed or came back empty leaves no placeholder. */
  private dropPendingMedia(message: ChatMessageView, toolId: string) {
    const segments = message.segments ?? [];
    const at = segments.findIndex(
      (candidate) => candidate.kind === "image" && candidate.pending === true && candidate.toolId === toolId
    );
    if (at < 0) return;
    const [gone] = segments.splice(at, 1);
    if (gone.kind === "image") gone.el?.remove();
  }

  /** "Select & edit" under a picture the AI made: opens the image editor, and
   *  the edited file takes the picture's place in the chat. */
  private editPictureButton(segment: ImageSegment): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "image-edit-open";
    button.appendChild(icon("pointer", 13));
    const label = document.createElement("span");
    label.textContent = "Select & edit";
    button.appendChild(label);
    button.addEventListener("click", () => {
      openImageEditor(segment.path, (edited) => {
        segment.path = edited;
        if (segment.el) segment.el.dataset["path"] = edited;
        if (segment.imgEl) {
          segment.imgEl.alt = fileNameFromPath(edited);
          segment.imgEl.removeAttribute("src");
          segment.loading = false;
          segment.tries = 0;
          this.wantImage(segment);
        }
        this.onPictureEdited?.();
      });
    });
    return button;
  }

  /** Square / Portrait / Wide under a picture the AI made on the Chat side:
   *  asks for the same picture again in that shape. */
  private pictureShapeButtons(segment: ImageSegment): HTMLButtonElement[] {
    const shapes = [
      ["Square", "square"],
      ["Portrait", "tall (portrait)"],
      ["Wide", "wide (landscape)"]
    ] as const;
    return shapes.map(([label, shape]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "image-edit-open";
      button.textContent = label;
      button.title = `Make it again, ${label.toLowerCase()}`;
      button.addEventListener("click", () =>
        this.onSend?.(`Draw ${fileNameFromPath(segment.path)} again as a ${shape} picture, same description.`, [])
      );
      return button;
    });
  }

  private attachScreenshot(message: ChatMessageView, segment: ToolSegment) {
    if (!segment.detail || segment.status !== "ok") return;
    let path: unknown;
    try {
      path = JSON.parse(segment.detail)?.path;
    } catch {
      return;
    }
    if (typeof path !== "string" || !path) {
      this.dropPendingMedia(message, segment.id);
      return;
    }
    const waiting = (message.segments ?? []).find(
      (candidate): candidate is ImageSegment =>
        candidate.kind === "image" && candidate.pending === true && candidate.toolId === segment.id
    );
    if (waiting) {
      waiting.path = path;
      waiting.pending = false;
      const placeholder = waiting.el;
      const tile = placeholder?.querySelector<HTMLElement>(".media-skeleton");
      const from = tile?.getBoundingClientRect();
      waiting.el = undefined;
      this.renderSegment(message, waiting);
      // The tile stays where it was until the picture is ready, then takes its
      // shape (loadImage), so the result grows out of the placeholder.
      if (from && from.width > 0 && waiting.imgEl && waiting.el) {
        const landing = document.createElement("div");
        landing.className = "media-skeleton landing";
        landing.style.width = `${from.width}px`;
        landing.style.height = `${from.height}px`;
        waiting.imgEl.before(landing);
        waiting.landingEl = landing;
        if (waiting.statusEl) waiting.statusEl.hidden = true;
      }
      if (placeholder && waiting.el) placeholder.replaceWith(waiting.el);
      else placeholder?.remove();
      return;
    }
    const already = (message.segments ?? []).some(
      (candidate): boolean => candidate.kind === "image" && candidate.path === path
    );
    if (already) return;
    this.pushSegment(message, {
      kind: "image",
      path,
      // A made picture sits at the top of the reply even when a helper made it:
      // inside the helper's folded block it was out of sight.
      parentId: segment.name === "generate_image" || segment.name === "generate_video" ? null : segment.parentId,
      ...(segment.name === "generate_image" ? { keep: true } : {}),
      ...(segment.name === "generate_video" ? { keep: true, video: true } : {})
    });
  }

  // ── Screenshots ─────────────────────────────────────────────────────────
  //
  // A run that drives a browser for hours takes hundreds of screenshots. Loading
  // each one the moment its row is drawn - full size, as text, and never let go
  // of - grew the window's memory by a megabyte a step, and reopening such a chat
  // (which the watchdog does after a freeze) fetched all of them at once and
  // froze the window again. So a picture is fetched only while its row is on
  // screen or near it, a few at a time, as a fitted copy; and it is let go of
  // when the row scrolls far away, its space kept so the page does not jump.

  /** How far past the screen a picture is still kept ready. */
  private static readonly IMAGE_MARGIN = "900px 0px";
  /** Fetches in flight at once. */
  private static readonly IMAGE_PARALLEL = 3;
  private imageObserver: IntersectionObserver | null = null;
  private imageRows = new WeakMap<Element, ImageSegment[]>();
  private imageQueue: ImageSegment[] = [];
  private imageActive = 0;

  /** Start watching a screenshot row: it loads when it comes near the screen. */
  /** Put a looked-at picture in the viewed row it follows, or start one. */
  private addViewedImage(segment: ImageSegment, container: HTMLElement) {
    // The live activity row is pinned to the end of the body while the reply
    // streams, so the row this picture belongs to sits just above it. Treating
    // that live row as the neighbour gave every screenshot after the first its
    // own "Viewed an image" line, and a run stacked a dozen of them down the
    // chat - the same pictures merge into one row once the run ends.
    let live: Element | null = null;
    let last = container.lastElementChild;
    while (last && last.classList.contains("assistant-pending")) {
      live = live ?? last;
      last = last.previousElementSibling;
    }
    let group = last instanceof HTMLDetailsElement && last.classList.contains("viewed-group") ? last : null;
    if (!group) {
      group = document.createElement("details");
      group.className = "image-block viewed-group";
      const summary = document.createElement("summary");
      summary.appendChild(icon("image", 13));
      const label = document.createElement("span");
      label.className = "image-label";
      summary.appendChild(label);
      const chevron = icon("chevron", 12);
      chevron.classList.add("think-chevron");
      summary.appendChild(chevron);
      const strip = document.createElement("div");
      strip.className = "image-block-body viewed-strip";
      group.append(summary, strip);
      // Above the run's live row: appended after it, the row would look like
      // the newest thing on screen and jump every time that row is re-pinned.
      if (live && live.parentElement === container) container.insertBefore(group, live);
      else container.appendChild(group);
    }
    const strip = group.querySelector<HTMLElement>(".viewed-strip")!;
    const thumb = document.createElement("div");
    thumb.className = "viewed-thumb";
    const image = document.createElement("img");
    image.className = "chat-image";
    image.alt = fileNameFromPath(segment.path);
    image.hidden = true;
    const status = document.createElement("div");
    status.className = "image-status";
    status.textContent = "Loading...";
    thumb.append(image, status);
    strip.appendChild(thumb);
    const count = strip.childElementCount;
    group.querySelector<HTMLElement>(".image-label")!.textContent =
      count === 1 ? "Viewed an image" : `Viewed ${count} images`;
    segment.el = group;
    segment.imgEl = image;
    segment.statusEl = status;
    attachImageActions(image, segment.path);
    this.watchImage(segment);
  }

  private watchImage(segment: ImageSegment) {
    const row = segment.el as HTMLDetailsElement | undefined;
    if (!row) return;
    if (!this.imageObserver) {
      this.imageObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            for (const seen of this.imageRows.get(entry.target) ?? []) {
              if (entry.isIntersecting) this.wantImage(seen);
              else this.dropImage(seen);
            }
          }
        },
        { rootMargin: Chat.IMAGE_MARGIN }
      );
    }
    // A viewed row holds several pictures; it is watched once for all of them.
    const held = this.imageRows.get(row);
    if (held) {
      held.push(segment);
      if (row.open) this.wantImage(segment);
      return;
    }
    const segments = [segment];
    this.imageRows.set(row, segments);
    this.imageObserver.observe(row);
    // Opening or closing the row itself is the reader's own choice.
    row.addEventListener("toggle", () => {
      for (const each of segments) {
        if (row.open) this.wantImage(each);
        else this.dropImage(each);
      }
    });
  }

  /** The row is near the screen: fetch its picture unless it is already there. */
  private wantImage(segment: ImageSegment) {
    const row = segment.el as HTMLDetailsElement | undefined;
    if (!row?.open) return;
    segment.want = true;
    if (segment.loading || segment.imgEl?.getAttribute("src")) return;
    segment.loading = true;
    this.imageQueue.push(segment);
    this.pumpImages();
  }

  private pumpImages() {
    while (this.imageActive < Chat.IMAGE_PARALLEL && this.imageQueue.length > 0) {
      // The newest row first: it is the one nearest the bottom, where the reader is.
      const next = this.imageQueue.pop()!;
      if (!next.want) {
        next.loading = false;
        continue;
      }
      this.imageActive += 1;
      void this.loadImage(next).finally(() => {
        this.imageActive -= 1;
        this.pumpImages();
      });
    }
  }

  /** The row is far from the screen: let go of its picture, keeping its space. */
  private dropImage(segment: ImageSegment) {
    segment.want = false;
    const image = segment.imgEl;
    if (!image || !image.getAttribute("src")) return;
    const body = image.parentElement;
    const height = image.offsetHeight;
    if (body && height > 0) body.style.minHeight = `${height}px`;
    image.removeAttribute("src");
    image.hidden = true;
    segment.url = undefined;
  }

  /**
   * Shape the placeholder tile to the picture it became - the size the picture
   * will show at (.image-block.made .chat-image) - then let the picture in.
   */
  private async landPicture(image: HTMLImageElement, tile: HTMLElement) {
    try {
      await image.decode();
      const room = Math.min(360, tile.parentElement?.clientWidth || 360);
      const scale = Math.min(room / image.naturalWidth, 420 / image.naturalHeight, 1);
      tile.style.width = `${Math.round(image.naturalWidth * scale)}px`;
      tile.style.height = `${Math.round(image.naturalHeight * scale)}px`;
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        await new Promise((done) => window.setTimeout(done, 520));
      }
    } catch {
      // A picture that will not decode shows its own error; nothing to shape.
    } finally {
      tile.remove();
    }
  }

  private async loadImage(segment: ImageSegment) {
    // Fetch once more when done: the row came back on screen mid-fetch, or the
    // file was not a drawable picture yet.
    let again = false;
    try {
      const url = await api.imagePreview(segment.path);
      // It may have scrolled away while the file was read.
      if (!segment.want) return;
      const image = segment.imgEl;
      if (image) {
        image.src = url;
        const drawable = await image.decode().then(
          () => true,
          () => image.naturalWidth > 0
        );
        // Let go of while it decoded (dropImage): showing it now left a broken
        // picture on screen that nothing fetched again.
        if (image.getAttribute("src") !== url) {
          again = segment.want === true;
          return;
        }
        if (!drawable) {
          // A broken-picture icon is never shown: the file may still be
          // landing, so it is read again twice before the row says so.
          image.removeAttribute("src");
          segment.tries = (segment.tries ?? 0) + 1;
          if (segment.tries < 3) {
            await new Promise((done) => window.setTimeout(done, 1500));
            // Scrolled away during the wait: it is fetched when it comes back.
            again = segment.want === true;
            return;
          }
          throw new Error("the file is not a picture this window can show");
        }
        segment.tries = 0;
        if (segment.landingEl) await this.landPicture(image, segment.landingEl);
        segment.landingEl = undefined;
        image.hidden = false;
        image.parentElement?.style.removeProperty("min-height");
      }
      segment.statusEl?.remove();
      this.scrollEnd();
    } catch (error) {
      segment.landingEl?.remove();
      segment.landingEl = undefined;
      if (segment.statusEl) {
        segment.statusEl.hidden = false;
        segment.statusEl.textContent = `Image unavailable: ${String(error)}`;
        segment.statusEl.classList.add("error");
      }
    } finally {
      segment.loading = false;
      if (again) this.wantImage(segment);
    }
  }

  handleEvent(event: AgentEvent) {
    // Console output belongs to the inspector panel, not the transcript. Bailing
    // out here matters: this method ends by syncing the live row and scrolling
    // to the bottom, and console lines can arrive far faster than frames.
    if (event.kind === "console_line") return;
    // The run's first real activity seals the send it began on. The preamble
    // and carrier-level events do not count - they land before the first real
    // model call, so the model has read nothing yet and the send can still
    // come back.
    if (SEALS_SEND.has(event.kind)) this.sealSend();
    if (this.swallowEnd) {
      // A recalled send's run can still emit while it winds down - a late
      // chunk must not paint a ghost reply whose rows were already removed.
      // Its end event clears the flag; nothing of it ever reaches the screen.
      if (event.kind === "completed" || event.kind === "cancelled" || event.kind === "error")
        this.swallowEnd = false;
      return;
    }
    const streamingChunk =
      event.kind === "assistant_chunk" || event.kind === "reasoning_chunk";
    // "Reconnecting" describes a wait, not the transcript, so anything that
    // actually happens clears it before the event itself is applied.
    if (event.kind !== "reconnecting") {
      const live = this.messages[this.messages.length - 1];
      if (live?.role === "assistant") live.reconnect = undefined;
    }
    // A structural event must never be applied on top of text that has not been
    // painted yet, so any queued chunk render is flushed before the switch.
    if (!streamingChunk) this.flushStream();
    switch (event.kind) {
      case "assistant_chunk": {
        const message = this.currentAssistant();
        if (event.parent_id) {
          // Text from inside a subagent belongs to its card, not the main
          // transcript: with parallel subagents their narration would otherwise
          // interleave with the parent's.
          const subagent = this.findSubagent(message, event.parent_id);
          if (subagent) {
            // A Research helper's notes carry raw [S#] tags: its row line shows
            // its section and the pages it has read (paintToolRow), not them.
            if (!this.isResearchRun(message)) {
              subagent.text = (subagent.text ?? "") + event.text;
              this.updateSubagentLive(subagent);
            }
            break;
          }
        }
        message.text += event.text;
        const segment = this.openTextFor(message);
        segment.text += event.text;
        this.dirtyText.add(segment);
        if (message.pendingNote === segment && segment.groupId) this.promoteIfImportant(message, segment);
        // The reply is arriving: the pill's speed follows this stream live.
        if (!event.parent_id) this.meter.streamChunk(event.text.length);
        break;
      }
      case "reasoning_chunk": {
        // A subagent's thinking stays out of the transcript entirely.
        if (event.parent_id) break;
        // Thinking is paced with the reply, so it counts toward the live rate.
        this.meter.streamChunk(event.text.length);
        const message = this.currentAssistant();
        // The stream is back: the wait that paused this thought does not count
        // as thinking.
        if (this.openThinking) this.resumeThought(this.openThinking);
        const segment = this.openThinkingFor(message);
        const paintedBefore = segment.text.length;
        segment.text += event.text;
        segment.lastTextMs = Date.now();
        this.followThought(message, segment);
        // The words go into the hidden body as plain text - no one reads them
        // there, but an empty body is how a wordless thought is hidden. The
        // delta is appended rather than the block rebuilt: reasoning streams
        // get long.
        const body = segment.bodyEl;
        if (body && this.thinkingPainted.get(segment) === paintedBefore) {
          body.append(event.text);
          this.thinkingPainted.set(segment, segment.text.length);
          const nowMs = segment.lastTextMs;
          if (this.showThoughts && segment.gistEl && (nowMs - this.lastThoughtGistAtMs >= 150 || segment.text.length < 240)) {
            this.lastThoughtGistAtMs = nowMs;
            segment.gistEl.textContent = thoughtGist(segment.text);
          }
        } else {
          // Anything that rewrote the block (a restore, the first chunk of a
          // fresh one) leaves the counts unequal, so it takes a full repaint.
          this.dirtyThinking.add(segment);
        }
        break;
      }
      case "reasoning_start": {
        // A provider that sends no reasoning deltas (the Responses wire) says
        // only that a call is in flight. Open the thinking row now, so the wait
        // is visible and counts; the text lands with the answer.
        if (event.parent_id) break;
        this.openThinkingFor(this.currentAssistant());
        break;
      }
      case "reconnecting": {
        // The run is waiting out a provider blip and will carry on by itself;
        // the live row says so instead of the event reading as a failure.
        const message = this.currentAssistant();
        message.reconnect = {
          attempt: event.attempt,
          waitMs: event.wait_ms,
          reason: event.reason,
          cause: event.cause,
          untilMs: Date.now() + event.wait_ms,
          // On the user's own key the wait is their provider's, not the plan's.
          ownKey: isOwnKeyProvider(this.activeProvider)
            ? (findModelOption(this.activeProvider, this.activeModel)?.providerLabel ?? this.activeProvider)
            : undefined
        };
        // A thought is still open across the wait: mark it, so the outage is
        // taken back out of its duration instead of reading as deep thinking.
        if (this.openThinking && this.openThinking.waitedFromMs === undefined) {
          this.openThinking.waitedFromMs = Date.now();
        }
        break;
      }
      case "tool_call": {
        // The checklist is its own block, not a tool row: drawn where the plan
        // was first made, then updated in place.
        if (event.name === "update_plan" && !event.parent_id) {
          const items = planItemsFrom(event.arguments);
          if (items) this.showPlan(this.currentAssistant(), items);
          break;
        }
        const message = this.currentAssistant();
        this.closeThinking();
        this.foldAgents(message);
        if (!event.parent_id) this.settleNote(message, true, event.name, event.arguments);
        this.openText = null;
        this.pushTool(message, {
          kind: "tool",
          id: event.id,
          name: event.name,
          args: event.arguments,
          status: "running",
          summary: "",
          depth: event.depth ?? 0,
          parentId: event.parent_id ?? null
        });
        // The file this step reaches fires its neuron in the brain view.
        const touched = touchedPath(event.name, event.arguments);
        if (touched) {
          brainTouch(this.projectFolder(), touched.path, touched.wrote);
          if (touched.wrote) this.brainEdits = true;
        }
        // Making a picture or a clip: its block appears now, as a placeholder
        // that shimmers while it is made, and the result takes its place.
        if ((event.name === "generate_image" || event.name === "generate_video") && !event.parent_id) {
          const video = event.name === "generate_video";
          message.making ??= video ? "video" : "image";
          message.el?.classList.add("msg-making");
          // The placeholder put up when the ask came in becomes this call's.
          const early = (message.segments ?? []).find(
            (candidate): candidate is ImageSegment =>
              candidate.kind === "image" && candidate.pending === true && !candidate.toolId
          );
          if (early && Boolean(early.video) === video) {
            early.toolId = event.id;
            break;
          }
          if (early) {
            message.segments?.splice(message.segments.indexOf(early), 1);
            early.el?.remove();
          }
          this.pushSegment(message, {
            kind: "image",
            path: "",
            parentId: null,
            keep: true,
            ...(event.name === "generate_video" ? { video: true } : {}),
            pending: true,
            toolId: event.id
          });
        }
        // A subagent's own tool calls point back at its card. Counting them
        // here keeps the card live; waiting for `subagent_end` would leave it
        // reading "tools: none - calls: 0" for the whole run.
        const parent = event.parent_id
          ? this.findSubagent(message, event.parent_id)
          : undefined;
        if (parent) {
          parent.toolCalls += 1;
          if (!parent.toolsUsed.includes(event.name)) parent.toolsUsed.push(event.name);
          (parent.steps ??= []).push(event.name);
          this.updateSubagent(parent);
        }
        break;
      }
      case "tool_result": {
        // An answered question resumes in a fresh reply, so the card a result
        // belongs to may live one reply back; find it wherever it is.
        const found = this.findToolMessage(event.id);
        if (!found) break;
        const { message, segment } = found;
        segment.status = event.ok ? "ok" : "error";
        segment.summary = event.summary;
        segment.detail = event.detail ?? undefined;
        this.updateToolCard(segment);
        const group = this.groupOfTool(message, segment);
        if (group) {
          this.updateGroup(group);
          if (group.closed && group.el) group.el.open = false;
        }
        this.foldLive(message);
        // With the last tool settled the turn goes back to the model, so its
        // next thought counts from here rather than from whenever the first
        // reasoning words arrive - a gateway may hold those back for seconds.
        if (!this.anyRunning(message)) message.thinkFromMs = Date.now();
        if (
          (segment.name === "take_screenshot" ||
            segment.name === "watch_video" ||
            segment.name === "view_image" ||
            segment.name === "generate_image" ||
            segment.name === "generate_video") &&
          event.ok
        ) {
          this.attachScreenshot(message, segment);
        }
        if (!event.ok && (segment.name === "generate_image" || segment.name === "generate_video")) {
          this.dropPendingMedia(message, segment.id);
        }
        break;
      }
      case "subagent_start": {
        const message = this.currentAssistant();
        this.closeThinking();
        this.settleNote(message, false);
        this.openText = null;
        const segment: SubagentSegment = {
          kind: "subagent",
          id: event.id,
          name: event.name,
          description: event.description,
          status: "running",
          summary: "",
          depth: event.depth ?? 1,
          parentId: event.parent_id ?? null,
          toolCalls: 0,
          toolsUsed: [],
          text: "",
          startedMs: Date.now(),
          steps: []
        };
        // A helper of a swarm joins its card.
        const swarm = (message.segments ?? []).find(
          (item): item is SwarmSegment => item.kind === "swarm" && (item.members ?? []).includes(event.id)
        );
        if (swarm) segment.swarm = swarm.id;
        this.pushSegment(message, segment);
        // Ultra says who started working, unless the helper has its own row in a Helpers panel.
        if (this.ultra && !swarm && event.description.trim()) {
          this.noteHelperStart(message, segment.title ?? event.description.trim(), segment.el);
        }
        break;
      }
      case "swarm": {
        const message = this.currentAssistant();
        this.closeThinking();
        this.settleNote(message, false);
        this.openText = null;
        // Real helpers are about to work: the decorative agents panel (Gemini 4
        // Argon) steps aside for good instead of sitting beside them.
        message.agentsPanel?.fold();
        message.agentsPanel?.el.remove();
        this.pushSegment(message, {
          kind: "swarm",
          id: event.id,
          total: event.total,
          limit: event.limit,
          members: event.members,
          briefs: event.briefs,
          files: event.files
        });
        break;
      }
      case "subagent_end": {
        const segment = this.findSubagentMessage(event.id);
        if (segment) {
          segment.status = event.ok ? "ok" : "error";
          segment.summary = event.summary;
          segment.toolCalls = event.tool_calls ?? 0;
          segment.toolsUsed = event.tools_used ?? [];
          segment.endedMs ??= Date.now();
          this.updateSubagent(segment);
        }
        break;
      }
      case "notice": {
        const message = this.currentAssistant();
        // The same notice again (a reminder that fired more than once) counts
        // up on its first line instead of stacking identical copies down the
        // transcript, the way the retry note does.
        const stem = event.text.replace(/\.\s*$/, "");
        const earlier = (message.segments ?? []).find(
          (segment): segment is NoteSegment =>
            segment.kind === "note" && (segment.text === event.text || segment.text.startsWith(`${stem} (`))
        );
        if (earlier) {
          const times = (Number(/\((\d+) times\)/.exec(earlier.text)?.[1]) || 1) + 1;
          earlier.text = `${stem} (${times} times).`;
          paintNote(earlier);
        } else {
          this.pushSegment(message, { kind: "note", text: event.text });
        }
        break;
      }
      case "stream_discarded": {
        // A reply that looped was stopped and thrown away: take back the words
        // and thinking it streamed in, so the retry starts on a clean slate.
        if (event.parent_id) break;
        const message = this.currentAssistant();
        this.takeBackStream(message, event.text_units, event.reasoning_units);
        // Said inside the steps row, not across the reply: it is how the work
        // went, not something the reader needs to act on.
        if (event.retrying) {
          const group = this.groupFor(message, null);
          // One line per steps row, counting up, instead of a new line for
          // every retry.
          const earlier = (message.segments ?? []).find(
            (segment): segment is NoteSegment =>
              segment.kind === "note" && segment.groupId === group.id && segment.text.startsWith(RETRY_NOTE)
          );
          if (earlier) {
            const times = (Number(/\((\d+) times\)/.exec(earlier.text)?.[1]) || 1) + 1;
            earlier.text = `${RETRY_NOTE} (${times} times) - the model kept getting stuck repeating itself.`;
            paintNote(earlier);
          } else {
            this.pushSegment(message, {
              kind: "note",
              text: `${RETRY_NOTE} - the last try got stuck repeating itself.`,
              groupId: group.id,
              at: Date.now()
            });
          }
        }
        break;
      }
      case "context_tokens": {
        // The provider's own count for the latest top-level call, prompt plus
        // reply, with what the prompt was made of.
        this.meter.setContext(
          {
            tokens: event.tokens,
            system: event.system ?? 0,
            tools: event.tools ?? 0,
            messages: event.messages ?? Math.max(0, event.tokens - (event.output ?? 0)),
            output: event.output ?? 0
          },
          contextWindowTokens(event.model)
        );
        break;
      }
      case "call_usage": {
        this.meter.addCall(event.input, event.cache, event.output, event.tps ?? null);
        break;
      }
      case "compacted": {
        // Auto-compact folded the older history away. The marker lands here,
        // at the fold, with the briefing tucked underneath; the chunks that
        // follow open a fresh reply below it, so the reply above it is done.
        // A reply holding nothing but the "auto-compacting" notice goes: the
        // marker says the same, and an empty reply is not a turn.
        const open = this.messages[this.messages.length - 1];
        const onlyNotice =
          open?.role === "assistant" &&
          open.streaming &&
          !(open.text ?? "").trim() &&
          (open.segments ?? []).length > 0 &&
          (open.segments ?? []).every(
            (segment) => segment.kind === "note" && segment.text.startsWith("Context nearly full")
          );
        if (onlyNotice) {
          this.closeThinking();
          open.el?.remove();
          this.messages.pop();
        } else {
          this.finishOpenReply();
        }
        const card: ChatMessageView = {
          role: "system",
          text: "",
          compaction: {
            summary: event.summary,
            tokensIn: event.input_tokens ?? 0,
            tokensOut: event.output_tokens ?? 0
          }
        };
        this.messages.push(card);
        this.renderMessage(card);
        break;
      }
      case "completed": {
        this.meter.endStream();
        const message = this.currentAssistant();
        message.streaming = false;
        this.releaseNote(message);
        this.closeThinking();
        this.closeGroups(message);
        this.settleRunning(message, "finished");
        this.appendSummary(message, event.summary);
        // A run cut off by its step budget still lands here: mark it partial
        // so the transcript says Stopped, not Finished, over unfinished work.
        message.endState = { kind: event.partial ? "partial" : "done", ...(event.proof ? { proof: event.proof } : {}) };
        this.finish(message);
        break;
      }
      case "cancelled": {
        this.meter.endStream();
        const message = this.currentAssistant();
        message.streaming = false;
        this.releaseNote(message);
        this.closeThinking();
        this.closeGroups(message);
        this.settleRunning(message, "stopped");
        message.endState = { kind: "stopped" };
        this.finish(message);
        break;
      }
      case "error": {
        this.meter.endStream();
        const message = this.currentAssistant();
        const freeHaiku = isFreeHaikuStop(event.message);
        if (event.message === LIMIT_STOP_MESSAGE || event.message === FUSION_FULL_MESSAGE || freeHaiku) {
          // The plan window emptied mid-run: the engine stopped before the next
          // model call, and the divider under this reply says why. A red error
          // line would only repeat it. Free Haiku turning a run away is the
          // same kind of stop; its card lands under the reply.
          message.streaming = false;
          this.releaseNote(message);
          this.closeThinking();
          this.closeGroups(message);
          this.settleRunning(message, "stopped");
          // The free name being full is its own end: the history must not
          // tell the model the plan ran out.
          message.endState = freeHaiku
            ? { kind: "free", reason: event.message }
            : { kind: event.message === FUSION_FULL_MESSAGE ? "full" : "limit" };
          this.finish(message);
          break;
        }
        // An error the engine sorted gets a card under the reply instead
        // (main.ts, run-errors.ts): what happened and the way on, in plain
        // words. One without a kind keeps the old red line.
        if (!event.code) {
          message.text += (message.text ? "\n\n" : "") + `**Error:** ${event.message}`;
          const segment = this.openTextFor(message);
          segment.text += (segment.text ? "\n\n" : "") + `**Error:** ${event.message}`;
          if (segment.el) this.paintReply(segment);
        }
        message.streaming = false;
        this.releaseNote(message);
        this.closeThinking();
        this.closeGroups(message);
        this.settleRunning(message, "interrupted");
        const card = event.code ? runErrorCard(event.code, event.message) : null;
        message.endState = card ? { kind: "failed", reason: `${card.title}. ${card.line}` } : { kind: "failed" };
        this.finish(message);
        break;
      }
    }
    if (streamingChunk) {
      this.scheduleStream();
      return;
    }
    // Keep the live row trailing the newest segment for the whole run. The
    // row is off screen while the reader is scrolled into history, so the
    // sync waits for it to come back rather than writing every event.
    if (this.pinnedToBottom) {
      const active = this.messages[this.messages.length - 1];
      if (active?.role === "assistant" && active.streaming) this.syncActivity(active);
    }
    this.scrollEnd();
  }

  /**
   * Queue a chunk repaint for the next frame, at most one per frame.
   *
   * Scrolling gets priority over the stream, two ways. While the reader is
   * scrolled into history the live tail is off screen, so repainting it would
   * only steal frames from the scroll: the queued text waits (a structural
   * event still flushes it, and the next chunk lands it once the stream is
   * followed again). And once a reply grows past STREAM_HEAVY_CHARS, repaints
   * take every other frame.
   */
  private scheduleStream() {
    if (this.streamFrame !== undefined || this.streamDelay !== undefined) return;
    if (!this.pinnedToBottom) return;
    // What the last repaint cost buys this one a rest, so a long reply in a
    // long chat cannot take the whole thread: the scroll, the Stop button and
    // the watchdog's beat all need a share of it. Under a frame's budget the
    // rest is nothing and the stream still paints every frame.
    const rest = Math.min(STREAM_REST_MAX_MS, Math.max(0, this.streamPaintMs * 2 - 16));
    if (rest > 0) {
      this.streamDelay = window.setTimeout(() => {
        this.streamDelay = undefined;
        this.paintStreamFrame();
      }, rest);
      return;
    }
    this.streamFrame = window.requestAnimationFrame(() => {
      this.streamFrame = undefined;
      this.paintStreamFrame();
    });
  }

  /** One paced repaint, with the live row and the scroll that follow it. */
  private paintStreamFrame() {
    const started = performance.now();
    if (this.dirtyChars() > STREAM_HEAVY_CHARS && !this.streamPaintFlip) {
      // Let this frame pass; the next one paints everything that piled up.
      this.streamPaintFlip = true;
    } else {
      this.streamPaintFlip = false;
      this.paintDirty();
    }
    const active = this.messages[this.messages.length - 1];
    if (active?.role === "assistant" && active.streaming) this.syncActivity(active);
    this.scrollEnd();
    // Measured past the scroll: following the live row is part of the cost,
    // and it is the part that grows with everything above the reply.
    this.streamPaintMs = performance.now() - started;
    // A skipped paint still owes the screen the queued text.
    if (this.dirtyText.size > 0 || this.dirtyThinking.size > 0) this.scheduleStream();
  }

  /** Paint queued chunks now, without the row-follow and scroll follow-up. */
  private flushStream() {
    if (this.streamFrame !== undefined) {
      window.cancelAnimationFrame(this.streamFrame);
      this.streamFrame = undefined;
    }
    if (this.streamDelay !== undefined) {
      window.clearTimeout(this.streamDelay);
      this.streamDelay = undefined;
    }
    this.paintDirty();
  }

  /** Drop a queued chunk repaint, for when the transcript is being replaced. */
  private discardStream() {
    if (this.streamFrame !== undefined) {
      window.cancelAnimationFrame(this.streamFrame);
      this.streamFrame = undefined;
    }
    if (this.streamDelay !== undefined) {
      window.clearTimeout(this.streamDelay);
      this.streamDelay = undefined;
    }
    this.dirtyText.clear();
    this.dirtyThinking.clear();
  }

  /** How much streaming text is waiting to be repainted. */
  private dirtyChars(): number {
    let chars = 0;
    for (const segment of this.dirtyText) chars += segment.text.length;
    return chars;
  }

  /**
   * A reply's markdown. Ultra's words are read plain, so the emoji the model
   * writes into its prose are taken out: marks belong to work - a tool row or a
   * progress note draws its own - never to a sentence. Code snippets keep every
   * character they contain, so a fenced block is never touched.
   */
  private paintReply(segment: TextSegment, streaming = false) {
    if (!segment.el) return;
    const raw = segment.hideFilesLine ? withoutFilesLine(withoutAppNotes(segment.text)) : withoutAppNotes(segment.text);
    const source = this.chatSide ? stripDocTagsForDisplay(raw) : raw;
    if (streaming) {
      this.paintLive(segment, segment.el, source);
    } else {
      segment.settled = undefined;
      segment.el.innerHTML = renderMarkdown(source);
      if (this.ultra) stripEmoji(segment.el);
    }
    // At Max, the step narration types in as it arrives.
    if (streaming && segment.el.closest<HTMLElement>(".msg")?.dataset["runMax"] === "1") {
      typeIn(segment.el, (segment.inkStarts ??= []));
    }
    // A reply still arriving is marked, so a busy diagram waits for its end
    // before the quality guard redraws it simpler (components/diagrams.ts).
    if (streaming) segment.el.dataset["streaming"] = "1";
    else delete segment.el.dataset["streaming"];
    // Mermaid blocks become pictures (instantly, once a diagram has been drawn).
    drawDiagrams(segment.el);
    // Picture files the reply names, `![what](path)`, are put in (chat-images.ts).
    showImages(segment.el, this.projectFolder());
  }

  /**
   * A reply still arriving: only its unfinished end is drawn again. Drawing
   * the whole reply on every frame cost more the longer it grew - in a long
   * answer most of each frame went to rebuilding paragraphs, tables and
   * diagrams that had not changed. The finished part (see settledEnd) stays
   * on screen as it is; the end is replaced. The result is the same page as
   * drawing it all, and the reply is drawn whole once more when it ends.
   */
  private paintLive(segment: TextSegment, el: HTMLElement, source: string) {
    let settled = segment.settled;
    // Anything unexpected - the text changed behind the finished part, or the
    // element was redrawn elsewhere - starts over from the top.
    if (!settled || !source.startsWith(settled.source) || el.childNodes.length < settled.nodes) {
      el.textContent = "";
      settled = segment.settled = { source: "", nodes: 0 };
    }
    while (el.childNodes.length > settled.nodes) el.lastChild!.remove();
    const cut = settledEnd(source, settled.source.length);
    if (cut > settled.source.length) {
      const finished = this.markdownNodes(source.slice(settled.source.length, cut));
      el.append(...finished);
      settled.nodes += finished.length;
      settled.source = source.slice(0, cut);
    }
    el.append(...this.markdownNodes(source.slice(settled.source.length)));
  }

  /** Markdown as nodes, ready to place. */
  private markdownNodes(markdown: string): Node[] {
    if (!markdown) return [];
    const box = document.createElement("div");
    box.innerHTML = renderMarkdown(markdown);
    if (this.ultra) stripEmoji(box);
    return Array.from(box.childNodes);
  }

  /**
   * Swap a diagram's text for its simpler version in the reply that holds
   * it, so the saved chat (and the phone) keep the simpler one. Returns
   * whether a reply held it.
   */
  replaceDiagramCode(original: string, simpler: string): boolean {
    let changed = false;
    for (const message of this.messages) {
      for (const segment of message.segments ?? []) {
        if (segment.kind !== "text" || !segment.text.includes(original)) continue;
        segment.text = segment.text.split(original).join(simpler);
        changed = true;
        if (segment.el) this.paintReply(segment, message.streaming === true);
      }
    }
    return changed;
  }

  private paintDirty() {
    for (const segment of this.dirtyText) {
      if (segment.el) this.paintReply(segment, true);
    }
    this.dirtyText.clear();
    for (const segment of this.dirtyThinking) {
      if (segment.bodyEl) {
        segment.bodyEl.textContent = segment.text;
        this.thinkingPainted.set(segment, segment.text.length);
      }
      if (this.showThoughts && segment.gistEl) segment.gistEl.textContent = thoughtGist(segment.text);
    }
    this.dirtyThinking.clear();
  }

  private currentAssistant(): ChatMessageView {
    let current = this.messages[this.messages.length - 1];
    if (!current || current.role !== "assistant" || current.streaming === false) {
      current = this.addAssistant();
    }
    return current;
  }

  /** Everything that ends one reply, leaving the run's own state alone. */
  private settleReply(message: ChatMessageView) {
    // The parallel-agents panel is a live stand-in for work the reader can
    // watch; once the reply is settled it folds, and it stays folded.
    this.foldAgents(message);
    // Any words still waiting for a frame land now, and the reply stops
    // counting as streaming: a busy diagram held back while it arrived can
    // now be redrawn simpler (components/diagrams.ts).
    this.flushStream();
    for (const segment of message.segments ?? []) {
      if (segment.kind !== "text" || !segment.el) continue;
      delete segment.el.dataset["streaming"];
      drawDiagrams(segment.el);
      showImages(segment.el, this.projectFolder());
    }
    message.endedMs = message.endedMs ?? Date.now();
    message.reconnect = undefined;
    this.clearPending(message);
    this.trimGoalMarker(message);
    this.markStepNotes(message);
    // Folding the work trail collapses a tall reply in one instant, and the
    // shrink drags the view up with it; the scroll after it lands the reader
    // back on the answer instead of wherever the collapse left them.
    this.foldWork(message, true);
    this.renderReplyActions(message);
    this.scrollEnd();
  }

  /**
   * The live run is blocked on a question or an approval card, or no longer.
   * The activity row under the reply says so while it lasts.
   */
  setWaiting(waiting: RunWait) {
    if (this.waiting === waiting) return;
    this.waiting = waiting;
    const message = this.messages[this.messages.length - 1];
    if (message?.role === "assistant" && message.streaming) this.syncActivity(message);
  }

  private finish(message: ChatMessageView) {
    // A run that has ended is making nothing: a placeholder still waiting
    // (the run was stopped or failed mid-picture, or no tool ever took it) goes.
    this.dropWaitingPicture(message, true);
    this.waiting = null;
    this.settleReply(message);
    this.running = false;
    this.setRunning(false);
  }

  private scrollEnd(force = false) {
    if (!force && !this.pinnedToBottom) {
      this.syncJumpButtons();
      return;
    }
    const el = this.transcript;
    // A background chat has no layout while it is off the page, so every
    // measurement reads zero; that is not the end of anything.
    if (!el.isConnected) return;
    // Writing scrollTop is a real scroll, so skip it when the view is already
    // at the bottom: a stream calls this every frame and the writes pile up.
    const bottom = el.scrollHeight - el.clientHeight;
    if (Math.abs(el.scrollTop - bottom) > 1) el.scrollTop = bottom;
    this.syncJumpButtons();
  }

  /**
   * Draw the pending queue. Rows are draggable: dropping one between two others
   * reorders the queue, and the top row is the one that runs next.
   */
  setQueue(items: QueuedMessage[]) {
    this.queueItems = items;
    // An edit whose row has already left the queue (it ran, or was removed) is
    // finished: there is nothing left on screen to type into.
    if (this.editingId && !items.some((item) => item.id === this.editingId)) {
      this.editingId = null;
    }
    this.queueList.innerHTML = "";
    this.queuePanel.hidden = items.length === 0;
    this.queueCount.textContent = items.length === 1 ? "1 pending" : `${items.length} pending`;
    for (const [index, item] of items.entries()) {
      this.queueList.appendChild(this.queueRow(item, index, items.length));
    }
  }

  private queueRow(item: QueuedMessage, index: number, total: number): HTMLElement {
    const editing = this.editingId === item.id;
    const sending = !!item.sending;
    const row = document.createElement("div");
    row.className = editing
      ? "queue-row editing"
      : sending
        ? "queue-row sending"
        : "queue-row";
    row.dataset.id = item.id;
    // While the row is open for typing, a drag would steal the caret; while it
    // is on its way into the running task, moving it would mean nothing.
    row.draggable = !editing && !sending;
    row.title = editing
      ? "Editing - Enter saves, Escape cancels"
      : sending
        ? "On its way into the running task"
        : "Drag to reorder";

    const thumb = document.createElement("span");
    thumb.className = "queue-thumb";
    const image = item.attachments.find((a) => a.kind === "image" && a.previewDataUrl);
    if (image?.previewDataUrl) {
      const img = document.createElement("img");
      img.src = image.previewDataUrl;
      img.alt = image.name;
      thumb.appendChild(img);
    } else {
      thumb.appendChild(icon(item.attachments.length > 0 ? "file" : "chat", 13));
    }
    row.appendChild(thumb);

    if (editing) {
      row.appendChild(this.queueEditor(item));
    } else {
      const text = document.createElement("span");
      text.className = "queue-text";
      text.textContent = withoutReadFirst(item.text).trim() || "(attachment only)";
      text.title = "Double-click to edit";
      text.addEventListener("dblclick", (event) => {
        event.stopPropagation();
        this.beginQueueEdit(item.id);
      });
      row.appendChild(text);
    }

    const actions = document.createElement("div");
    actions.className = "queue-actions";

    // Position badge: makes the running order obvious at a glance.
    const order = document.createElement("span");
    order.className = "queue-order";
    order.textContent = `${index + 1}/${total}`;
    actions.appendChild(order);

    if (index > 0) {
      const promote = document.createElement("button");
      promote.type = "button";
      promote.className = "queue-btn";
      promote.title = "Send this one next";
      promote.appendChild(icon("up", 13));
      promote.disabled = sending;
      promote.addEventListener("click", (event) => {
        event.stopPropagation();
        this.onQueuePromote?.(item.id);
      });
      actions.appendChild(promote);
    }

    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "queue-btn";
    edit.title = "Edit this message";
    edit.appendChild(icon("edit", 13));
    edit.disabled = sending;
    // Opening the editor on mousedown, not click: the click would otherwise be
    // lost when a repaint replaces this very button between press and release.
    edit.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.beginQueueEdit(item.id);
    });
    actions.appendChild(edit);

    // Hand the message to the task that is running right now: it joins at the
    // model's next step instead of waiting for the run to end. This is not
    // Stop, so nothing the run has already done is rolled back.
    const send = document.createElement("button");
    send.type = "button";
    send.className = "queue-btn queue-send";
    send.title = sending
      ? "Handed over - it joins the task at its next step"
      : "Send into the task that is running now";
    send.appendChild(icon("send", 13));
    send.disabled = sending;
    send.addEventListener("click", (event) => {
      event.stopPropagation();
      if (item.sending) return;
      this.onQueueSend?.(item.id);
    });
    actions.appendChild(send);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "queue-btn";
    remove.title = "Remove from the queue";
    remove.appendChild(icon("trash", 13));
    remove.disabled = sending;
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      this.onQueueRemove?.(item.id);
    });
    actions.appendChild(remove);

    const grip = document.createElement("span");
    grip.className = "queue-grip";
    grip.title = "Drag to reorder";
    grip.appendChild(icon("menu", 13));
    actions.appendChild(grip);

    row.appendChild(actions);
    if (!editing) this.enableQueueDrag(row);
    return row;
  }

  /** Open one pending row for typing. */
  beginQueueEdit(id: string) {
    if (this.editingId === id) return;
    // A row already on its way into the running task is no longer editable:
    // the model may be reading it at this very moment.
    if (this.queueItems.some((item) => item.id === id && item.sending)) return;
    this.editingId = id;
    this.setQueue(this.queueItems);
  }

  /**
   * The in-place editor for one pending row. Enter saves, Shift+Enter starts a
   * new line, and Escape puts the original back. A textarea rather than a plain
   * input, so a longer message stays readable while it is being fixed.
   */
  private queueEditor(item: QueuedMessage): HTMLTextAreaElement {
    const input = document.createElement("textarea");
    input.className = "queue-edit";
    input.rows = 1;
    input.value = withoutReadFirst(item.text);
    input.spellcheck = false;
    input.setAttribute("aria-label", "Edit this pending message");
    const grow = () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 96)}px`;
    };
    // Kept off the row's drag handlers, which would fight the caret.
    input.addEventListener("pointerdown", (event) => event.stopPropagation());
    input.addEventListener("input", grow);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.exitQueueEdit(item);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        this.commitQueueEdit(item);
      }
    });
    input.addEventListener("blur", () => this.commitQueueEdit(item));
    // The row is already on the page, so the caret can land straight in it.
    requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      grow();
    });
    return input;
  }

  /**
   * Hand a settled edit to the host, which owns the queue and repaints. A row
   * with no text and no attachment would erase itself, so that case is refused
   * here - the delete button is how a pending message is dropped.
   */
  private commitQueueEdit(item: QueuedMessage) {
    const input = this.queueList.querySelector<HTMLTextAreaElement>(
      `.queue-row[data-id="${item.id}"] .queue-edit`
    );
    if (!input) return;
    // A queued video ask keeps its read-first line through an edit of its words.
    const typed = input.value.trim();
    const next = isReadFirst(item.text) && typed ? readFirstPrompt(typed) : typed;
    const keepable = next !== "" || item.attachments.length > 0;
    if (keepable && next !== item.text) {
      this.editingId = null;
      this.onQueueEdit?.(item.id, next);
      return;
    }
    this.exitQueueEdit(item);
  }

  /** Close one editor, rebuilding just that row so the others keep their nodes. */
  private exitQueueEdit(item: QueuedMessage) {
    this.editingId = null;
    const row = this.queueList.querySelector<HTMLElement>(`.queue-row[data-id="${item.id}"]`);
    const index = this.queueItems.findIndex((queued) => queued.id === item.id);
    if (!row || index < 0) return;
    row.replaceWith(this.queueRow(this.queueItems[index], index, this.queueItems.length));
  }

  /**
   * Drag one pending row above or below its neighbours. The drop line shows
   * where it will land, and the new order is handed back to the host.
   */
  private enableQueueDrag(row: HTMLElement) {
    row.addEventListener("dragstart", (event) => {
      row.classList.add("dragging");
      event.dataTransfer?.setData("text/plain", row.dataset.id ?? "");
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    });
    row.addEventListener("dragend", () => {
      row.classList.remove("dragging");
      this.clearDropMarks();
    });
    row.addEventListener("dragover", (event) => {
      if (!this.queueList.querySelector(".queue-row.dragging")) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const box = row.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
      this.clearDropMarks();
      row.classList.add(after ? "drop-after" : "drop-before");
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      const dragged = this.queueList.querySelector(".queue-row.dragging");
      const draggedId = dragged instanceof HTMLElement ? dragged.dataset.id : undefined;
      const targetId = row.dataset.id;
      if (!draggedId || !targetId || draggedId === targetId) {
        this.clearDropMarks();
        return;
      }
      const box = row.getBoundingClientRect();
      const after = event.clientY > box.top + box.height / 2;
      const ids = Array.from(this.queueList.querySelectorAll<HTMLElement>(".queue-row"))
        .map((el) => el.dataset.id)
        .filter((id): id is string => Boolean(id));
      const from = ids.indexOf(draggedId);
      ids.splice(from, 1);
      const insertAt = ids.indexOf(targetId) + (after ? 1 : 0);
      ids.splice(insertAt, 0, draggedId);
      this.clearDropMarks();
      this.onQueueReorder?.(ids);
    });
  }

  private clearDropMarks() {
    for (const el of this.queueList.querySelectorAll(".queue-row")) {
      el.classList.remove("drop-before", "drop-after");
    }
  }
}

/**
 * The live row while a run waits out a provider error. "High usage demand"
 * speaks for the plan's own models when they are busy; a run on the user's
 * key names that provider instead, so its outage is not read as ours. A lost
 * connection, a reply that stopped, or this PC's usage report says so: they
 * all used to read as busy models (Dec 7, 2026).
 */
function reconnectText(ownKey: string | undefined, seconds: number, cause?: ReconnectCause): string {
  if (ownKey) return `${ownKey} (your key) isn't answering — retrying in ${seconds}s…`;
  switch (cause) {
    case "offline":
      return `No connection to HORMACHUELOS — trying again in ${seconds}s…`;
    case "stalled":
      return `The reply stopped coming — picking it back up in ${seconds}s…`;
    case "unreported":
      return `Syncing your usage with your account — trying again in ${seconds}s…`;
    case "signin":
      return `Checking your sign-in — trying again in ${seconds}s…`;
    case "agent":
      return `The agent hit an error and is retrying — back in ${seconds}s…`;
    default:
      return `High usage demand right now — getting you back in ${seconds}s…`;
  }
}
