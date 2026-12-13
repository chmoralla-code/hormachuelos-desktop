import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { HouseSettings } from "./cloud";
import type { BridgeDriver, ProviderInstance, ProviderStatus } from "./bridge";
import type { CitationStyle, ResearchLength } from "./components/research";

/**
 * The engine's exact stop message when a plan window empties mid-run. It has to
 * match `LIMIT_STOP` in `src-tauri/src/agent.rs`.
 */
export const LIMIT_STOP_MESSAGE = "usage limit reached";

/**
 * What kind of failure ended a run, as `run_error_code` in
 * `src-tauri/src/agent.rs` sorts it. "limit" and "full" keep their own
 * notices; src/run-errors.ts has the card for every other one.
 */
export type RunErrorCode =
  | "signed_out"
  | "key_refused"
  | "no_credit"
  | "busy"
  | "model_limit"
  | "plan"
  | "limit"
  | "full"
  | "offline"
  | "stalled"
  | "too_long"
  | "provider_error"
  | "provider_empty"
  | "provider_offline"
  | "unknown";

/**
 * The engine's exact stop message when HORMACHUELOS Fusion (free) has no room
 * left. The app shows its own notice for it instead of an error; it has to
 * match `FUSION_FULL_STOP` in `src-tauri/src/agent.rs`.
 */
export const FUSION_FULL_MESSAGE =
  "The free model is at full capacity right now. Continue with another model, or try the free one again later.";

/**
 * A Free Haiku refusal from the gateway (time used up, paused, a chat too long
 * for it...). The reply ends quietly instead of on an error line and a card
 * under it says why. The openings have to match `freeRefusal` and
 * `HAIKU_TOO_LONG` in `supabase/functions/llm-proxy/free-haiku.mjs`: "Free
 * time ..." and "... for the free models" since the second free name, "Free
 * Haiku ..." and "... for Haiku 5.5" from a gateway before it.
 */
export function isFreeHaikuStop(message: string | undefined): boolean {
  // Too many calls in a minute passes within the minute: the run reconnects (agent.rs haiku_refusal).
  return /^(?:Free (?:Haiku|time)(?! is getting too many requests)|This chat is too long for (?:Haiku 5\.5|the free models))/.test(
    message ?? ""
  );
}

/** One saved skill, as the Customize window lists it. */
export interface SkillInfo {
  name: string;
  description: string;
  /** "project", "personal" or "builtin". */
  scope: string;
  enabled: boolean;
  /** A built-in skill behind a plan this account is not on (the Roblox plan). */
  locked: boolean;
  path: string | null;
  files: string[];
}

export interface SkillFull extends SkillInfo {
  instructions: string;
}

/** A saved prompt behind "/name". `{input}` takes the words typed after it. */
export interface CustomCommand {
  name: string;
  description: string;
  prompt: string;
}

/** The user's own mode: instructions on top of a built-in mode. */
export interface CustomMode {
  id: string;
  name: string;
  description: string;
  instructions: string;
  /** "none" (Auto), "build", "ask" or "plan". */
  base: string;
}

export interface ModsData {
  commands: CustomCommand[];
  modes: CustomMode[];
}

/** One value a connector in the gallery asks for. */
export interface ConnectorField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder: string;
  help: string;
}

export interface ConnectorCatalogEntry {
  id: string;
  name: string;
  summary: string;
  setupUrl: string;
  needsNode: boolean;
  /** Added by signing in through the browser - no token to paste. */
  signIn: boolean;
  fields: ConnectorField[];
}

/** A connector the user added, with its live state. */
/** Whether the brain's tools (Python and graphify) are on this PC (brain.rs). */
export type BrainStatus =
  | { state: "missing" }
  | { state: "preparing"; percent: number; step: string }
  | { state: "ready" }
  | { state: "failed"; message: string };

/** One project's knowledge graph, as the brain button sees it. */
export interface BrainBuild {
  project: string;
  state: "none" | "building" | "ready" | "failed";
  nodes: number;
  edges: number;
  files: number;
  builtAt: number | null;
  message: string | null;
  /** While building: how far the map has come, 0 to 100. */
  percent: number | null;
  /** While building: what it is doing, in a few plain words. */
  step: string | null;
}

/** The graph folded to files, for the neuron view. */
export interface BrainGraph {
  nodes: { path: string; name: string; symbols: number; degree: number; group: number }[];
  /** [from node, to node, weight] */
  links: [number, number, number][];
  groups: number;
  totalFiles: number;
  totalNodes: number;
  totalEdges: number;
  trimmed: boolean;
}

export interface BrainFileDetail {
  path: string;
  defines: { name: string; line: string }[];
  uses: { path: string; links: number }[];
  usedBy: { path: string; links: number }[];
}

export interface ConnectorStatus {
  id: string;
  name: string;
  catalog: string;
  kind: string;
  enabled: boolean;
  /** "oauth" when it signs in through the browser. */
  auth: string;
  /** "off", "starting", "connected", "signin" (waiting for a browser sign-in) or "error". */
  state: string;
  error: string | null;
  tools: string[];
  hasSecrets: boolean;
  signedIn: boolean;
}

/** Run on phone: the Expo server the app started, and what it printed. */
/** A computer that runs phones for the Device tab: this one, or one reached over SSH. */
export interface DeviceHostInfo {
  id: string;
  label: string;
  kind: "local" | "ssh";
  ready: boolean;
  error: string | null;
  platforms: string[];
  /** This PC lacks what Android needs, and the tab can set it up. */
  canSetup: boolean;
}

/** The Device tab's one-click Android setup. */
export type AndroidSetupStatus =
  | { state: "idle" }
  | { state: "running"; percent: number; step: string }
  | { state: "done"; speedup: string | null; canFixSpeedup: boolean }
  | { state: "failed"; message: string };

export interface DeviceInfo {
  hostId: string;
  id: string;
  platform: "android" | "ios";
  name: string;
  version: string;
  booted: boolean;
  physical: boolean;
  model: string | null;
}

export interface DeviceList {
  hosts: DeviceHostInfo[];
  devices: DeviceInfo[];
}

export interface DeviceConnection {
  hubUrl: string;
  token: string;
}

export interface ExpoStatus {
  running: boolean;
  url: string | null;
  tunnel: boolean;
  root: string | null;
  log: string[];
}

export interface PaneDevice {
  id: string;
  label: string;
  /** The device's screen in CSS pixels, before the pane shrinks it to fit. */
  width: number;
  height: number;
  /** False only for the plain desktop entry. */
  mobile: boolean;
  /** "ios", "android" or "desktop"; absent from builds before it existed. */
  platform?: "ios" | "android" | "desktop";
}

/** The proof badge on a finished reply: what the app itself checked on the
 *  run's work before it could call itself done (agent.rs `Proof`). */
export interface RunProof {
  verdict: "verified" | "failed" | "unchecked";
  checks: { label: string; passed: boolean }[];
}

/** What a run's reconnect waits on: busy models, no connection, a reply that stopped, this PC's usage report, or a Bridge agent's own retry. */
export type ReconnectCause = "busy" | "offline" | "stalled" | "unreported" | "signin" | "agent";

export type AgentEvent =
  | { kind: "assistant_chunk"; session_id: string; text: string; parent_id: string | null }
  | { kind: "reasoning_chunk"; session_id: string; text: string; parent_id: string | null }
  | { kind: "reasoning_start"; session_id: string; parent_id: string | null }
  | {
      kind: "tool_call";
      session_id: string;
      id: string;
      name: string;
      arguments: any;
      depth: number;
      parent_id: string | null;
    }
  | {
      kind: "tool_result";
      session_id: string;
      id: string;
      ok: boolean;
      summary: string;
      detail: string | null;
      depth: number;
      parent_id: string | null;
      /** Chat runs only: the chat has read something on this PC (the link guard's mark). */
      read_local?: boolean;
    }
  | {
      kind: "subagent_start";
      session_id: string;
      id: string;
      name: string;
      description: string;
      depth: number;
      parent_id: string | null;
    }
  | {
      kind: "subagent_end";
      session_id: string;
      id: string;
      ok: boolean;
      summary: string;
      depth: number;
      parent_id: string | null;
      tool_calls: number;
      tools_used: string[];
    }
  /** Three helpers or more in one step: the chat puts them under one card. */
  | {
      kind: "swarm";
      session_id: string;
      id: string;
      total: number;
      limit: number;
      /** The helpers' call ids: each one's `subagent_start` joins this card. */
      members: string[];
      /** Each member's brief, in the order of `members` (older engines leave it out). */
      briefs?: string[];
      /** A crew's files, one list per member (a plain fan-out sends none). */
      files?: string[][];
    }
  | { kind: "console_line"; session_id: string; stream: string; line: string }
  | { kind: "notice"; session_id: string; text: string }
  | {
      kind: "stream_discarded";
      session_id: string;
      parent_id: string | null;
      text_units: number;
      reasoning_units: number;
      /** False when this was the last try and the run is about to stop. */
      retrying: boolean;
    }
  | { kind: "key_rejected"; session_id: string; provider: string; key_tail: string; detail: string }
  | {
      kind: "ask";
      session_id: string;
      id: string;
      questions: AskQuestion[];
      /** The run's mode ("plan", "build", ...), for the numbers. */
      mode: string;
      /** Set when a subagent asks: its task, so the card says who is asking. */
      origin: string | null;
      /** Where "Remember this choice" saves: this project, or every chat. */
      remember_scope: "project" | "personal";
    }
  /** A step waits for the user's yes under the approval level. The card only
   *  shows at this PC: the phone never sees this event and cannot answer it. */
  | { kind: "confirm"; session_id: string; id: string; tool: string; title: string; target: string; remember?: boolean }
  | {
      kind: "context_tokens";
      session_id: string;
      model: string;
      /** The whole call: prompt plus reply. */
      tokens: number;
      /** The prompt's parts, shared out of the provider's prompt count. */
      system?: number;
      tools?: number;
      messages?: number;
      output?: number;
    }
  /** One model call's tokens, for the chat's running total and cache hit rate. */
  | {
      kind: "call_usage";
      session_id: string;
      input: number;
      cache: number;
      output: number;
      /** Tokens per second the call streamed at; absent when unmeasurable. */
      tps?: number | null;
    }
  | {
      kind: "compacted";
      session_id: string;
      dropped: number;
      summary: string;
      /** Tokens the summariser read (prompt in). */
      input_tokens: number;
      /** Tokens the summary itself took (output). */
      output_tokens: number;
    }
  | {
      kind: "reconnecting";
      session_id: string;
      attempt: number;
      wait_ms: number;
      reason: string;
      /** What the wait is about (agent.rs reconnect_kind); the chat words its line by it. */
      cause?: ReconnectCause;
    }
  | { kind: "completed"; session_id: string; summary: string; partial?: boolean; proof?: RunProof | null }
  | { kind: "cancelled"; session_id: string; iteration: number }
  | { kind: "error"; session_id: string; message: string; code?: RunErrorCode }
  /** A pending message the user sent into the running task: it joins the
   *  conversation at the model's next step, and the queue row moves into the
   *  transcript when this arrives. */
  | { kind: "steered"; session_id: string; id: string; text: string }
  /** A steer that arrived too late to be read; it stays in the queue. */
  | { kind: "steer_returned"; session_id: string; id: string };

/** How much the agent may do before it asks: Ask for approval, Approve for
 *  me (only risky steps ask), Full access (nothing asks). */
export type ApprovalLevel = "ask" | "auto" | "full";

/** One row of the projects list. */
/** A memory file, for the editor (see src-tauri/src/memory.rs). */
export interface MemoryView {
  text: string;
  file: string;
  limit: number;
  /** AGENTS.md or the like, when the project keeps one; it is read too. */
  instructionsFile: string | null;
}

export interface ProjectInfo {
  path: string;
  /** What the app shows: the user's name for it, else the folder's. */
  name: string;
  /** The folder's own name on disk. */
  folder: string;
  /** False when the folder was moved or deleted since. */
  exists: boolean;
  pinned: boolean;
  /** True when the user gave it a name of their own. */
  renamed: boolean;
  /** Verify before done, its test command, and folders protected as live data. */
  prefs: ProjectPrefs;
}

export interface ProjectPrefs {
  verify: boolean;
  testCommand: string | null;
  /** Absolute folder paths. */
  protected: string[];
}

/** What the project menu offers: the detected test command and folders to protect. */
export interface ProjectSafetyHints {
  testCommand: string | null;
  suggestedProtected: string[];
}

/** The composer modes. "none" is the default and changes nothing. */
export type AgentMode = "none" | "plan" | "ask" | "build" | "ultra" | "fast" | "agentic" | "motion";

/**
 * Where one provider's credential comes from, as a connect row reports it.
 * Never the secret: only whether an answer exists, and which one answers.
 */
/** One model a connected provider offers (`llm::listing::ListedModel`). */
export interface ListedModel {
  id: string;
  label: string;
  context: number | null;
}

/** A provider the user added by hand (`config::CustomProvider`). */
export interface CustomProvider {
  /** `custom-...`; empty when adding a new one, so the engine names it. */
  id: string;
  name: string;
  baseUrl: string;
  /** Model ids typed by hand, for a server that does not list its own. */
  models: string[];
}

export interface ApiKeyState {
  provider: string;
  /** A key in the OS keyring, saved from the connect screen. */
  stored: boolean;
  /** A variable this process already carries (the provider's `env` method). */
  environment: boolean;
  /** The session key the account handed out for this run. */
  runtime: boolean;
  /** Any of the three - the row shows green when this is true. */
  ready: boolean;
  /** The variable the `environment` flag read, when the provider has one. */
  envVar: string | null;
}

export interface Settings {
  provider: string;
  model: string;
  baseUrl: string | null;
  maxIterations: number;
  theme: string;
  recentProjects: string[];
  /** The old Workspace / Full switch; the approval level replaced it. */
  permission: string;
  /** How much the agent may do before it asks. */
  approval: ApprovalLevel;
  /** Names the user gave projects, by folder path. */
  projectNames: Record<string, string>;
  /** Projects pinned to the top of the list, by folder path. */
  pinnedProjects: string[];
  /** Where New project creates folders; null is Documents/Hormachuelos. */
  projectsDir: string | null;
  /** Base folder for tool paths when no project is open. */
  workspaceDir: string | null;
  /** Demo subscription tier that scales the usage limits. */
  plan: string;
  /** Composer mode. "none" runs the agent exactly as it does without modes. */
  agentMode: AgentMode;
  /** Reasoning effort: the composer's ladder id, folded onto the provider's
   *  "low" | "medium" | "high" | "max" when a request is built. */
  reasoningEffort: string;
  /** The fast switch: only GPT 6.1 Sol has it. The run is paced at the fast
   *  rate and every token is billed at twice the name's rate. */
  fastMode?: boolean;
  fusion?: boolean;
  /** Closing the window hides the app to the tray instead of quitting, so a
   *  paired phone keeps a running machine to reach. On by default. */
  keepRunningInTray: boolean;
  /** Full-potential computer use: the agent may drive the whole PC - the real
   *  pointer, real clicks, real keys in the user's own apps - not just the
   *  software's preview window. */
  fullControl: boolean;
  /** The one-time "full potential" card was shown. It is shown exactly once, so
   *  a "No" is remembered as an answer. */
  controlPrompted: boolean;
  /** The AI may use the Device tab's phones (Settings > Computer use). */
  deviceAi: boolean;
  /** Minutes a question waits before the card picks the recommended options
   *  itself; 0 waits for as long as it takes. */
  askWaitMinutes: number;
  /** Helpers that work at once when a big job is split across them; 0 is Off. */
  swarmWorkers: number;
  /** "Helpers at once" is Automatic: as many as the crew plan has pieces. */
  swarmAuto?: boolean;
  /** After each finished reply, a grayed-out guess at the next message in
   *  the box. Tab takes it; nothing is sent by it. On unless turned off. */
  promptSuggestions?: boolean;
  /** Mermaid diagrams in replies, drawn as pictures. On unless turned off. */
  diagrams?: boolean;
  /** How long answers and Done summaries are. Short unless picked. */
  replyLength?: ReplyLength;
}

export type ReplyLength = "short" | "medium" | "long";

/** One rolling usage window: the weekly limit or the 5-hour cap. */
export interface UsageWindow {
  window: string;
  used: number;
  limit: number;
  /** Percent still available, 0-100. */
  remainingPct: number;
  /** Epoch ms when the window frees up, or null when nothing is counted. */
  resetsAt: number | null;
  /** On the 5-hour window: the window ("Weekly") that has less left and holds
   *  it back, so remainingPct is what the week still allows. */
  heldBy?: string | null;
}

export interface ModelUsage {
  model: string;
  /** Cap-weighted tokens, the count the plan's windows spend. */
  tokens: number;
  input: number;
  output: number;
  cache: number;
  cost: number;
  earnings: number;
  profit: number;
}

/** One model's account-wide totals, as the server sums them. */
export interface ServerModelUsage {
  model: string;
  tokens: number;
  input: number;
  output: number;
  cache: number;
}

export interface PlanOption {
  id: string;
  label: string;
  weeklyLimit: number;
}

export interface UsageSummary {
  plan: string;
  planLabel: string;
  multiplier: number;
  currency: string;
  /** The rolling 5-hour cap: limit 0 while the account has it switched off. */
  fiveHour: UsageWindow;
  weekly: UsageWindow;
  models: ModelUsage[];
  totals: ModelUsage;
  plans: PlanOption[];
}

export interface ThreadMeta {
  id: string;
  title: string;
  updatedMs: number;
  /** Kept at the top of its workspace. */
  pinned?: boolean;
  /** Put away: hidden unless the sidebar is asked to show archived chats. */
  archived?: boolean;
  /** The Chat side's group (`ChatGroup.id`) it sits in, if any. */
  group?: string;
  /** A Bridge chat's project folder; the Bridge list files it there. */
  folder?: string;
}

/** A chat whose messages hold the words searched for. */
export interface ThreadHit {
  id: string;
  /** The words around the first match, on one line. */
  snippet: string;
}

/** One of the Chat side's groups: a folder in its chat list. */
export interface ChatGroup {
  id: string;
  name: string;
  /** What every Chat reply in this group follows. */
  instructions?: string;
}

/** One of a Chat group's files: a copy kept in the app. */
export interface GroupFile {
  name: string;
  size: number;
}

export interface PiPackage {
  source: string;
  name: string;
  path: string | null;
  filtered: boolean;
}

export interface PiStatus {
  installed: boolean;
  version: string | null;
  binary: string | null;
  packages: PiPackage[];
  error: string | null;
}

/** A package from the bundled "most downloaded" pi.dev catalog. */
export interface PiCatalogPackage {
  name: string;
  /** Install source Pi expects, e.g. `npm:pi-lens`. */
  source: string;
  downloads: number;
  summary: string;
}

export interface PiCatalog {
  /** The day the download counts were read from pi.dev/packages. */
  snapshot: string;
  packages: PiCatalogPackage[];
}

/** A file the user attached to a message: pasted, picked, or dropped. */
export interface AttachmentInfo {
  /** Absolute path on disk; attachments are stored before the run starts. */
  path: string;
  name: string;
  /** "image" | "video" | "audio" | "file" */
  kind: string;
  mime: string;
  size: number;
  /** Small data URL for image thumbnails; null for other kinds. */
  previewDataUrl: string | null;
}

export function mediaUrl(path: string): string {
  return convertFileSrc(path, "asset");
}

/** A screen or window the phone's live view can show. */
export interface ScreenSource {
  /** `monitor:{id}`, `window:{id}`, or `app:preview`. */
  id: string;
  label: string;
  kind: "monitor" | "window" | "app";
  width: number;
  height: number;
}

/** One captured frame, encoded for the phone to paint. */
export interface ScreenFrame {
  source: string;
  label: string;
  width: number;
  height: number;
  /** A `data:image/jpeg;base64,...` URL. */
  data: string;
  /** The system pointer over the source, as fractions of the picture (screens and windows only). */
  pointer?: { fx: number; fy: number };
}

/** The parts of a screen or window that changed since the last call (screen.rs `screen_tiles`). */
export interface ScreenTiles {
  source: string;
  width: number;
  height: number;
  /** True when `tiles` is one piece covering the whole picture. */
  full: boolean;
  /** Picture pixels; `data` is plain base64 JPEG, no `data:` prefix. */
  tiles: { x: number; y: number; w: number; h: number; data: string }[];
  pointer?: { fx: number; fy: number };
}

/** A rectangle of the app window, in its own CSS pixels. */
export interface ShotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkspaceNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  children: WorkspaceNode[] | null;
}

export interface DirEntryInfo {
  name: string;
  path: string;
}

export interface DirListing {
  path: string;
  parent: string | null;
  entries: DirEntryInfo[];
  drives: string[];
}

/** One element the design-mode picker hovered or selected in the preview pane. */
export interface DesignSnapshot {
  selector: string;
  tag: string;
  label: string;
  html: string;
  /** Viewport coordinates in the page, for drawing its own highlight. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Document coordinates, for cropping the element's own screenshot. */
  pageX: number;
  pageY: number;
  /** Where it comes from in the code ("src/components/SearchBar.tsx:42",
   *  or a component name), read from a dev build; empty when unknown. */
  source?: string;
  /** A plain-language name ("“Order now” button", "Search bar"), design-source.ts friendlyName. */
  name?: string;
}

/** A question an extension in a delegated run is asking on screen. */
export interface PiUiRequest {
  id: string;
  method: "select" | "confirm" | "input" | "editor";
  title: string | null;
  message: string | null;
  options: string[] | null;
  placeholder: string | null;
  prefill: string | null;
  timeoutMs: number | null;
  /** The chat whose run asked; null when the request arrived with no session. */
  sessionId?: string | null;
}

/** The user's answer to one question, in the shapes the engine expects. */
export interface PiUiAnswer {
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
}

/** One choice inside a question the app's own agent asks. */
export interface AskOption {
  label: string;
  description: string | null;
  recommended: boolean;
  /** Something to look at beside the choice; see agent.rs `AskPreview`. */
  preview?: AskPreview;
}

/** An option's preview: a palette, a short snippet, or a picture (data URL). */
export type AskPreview =
  | { kind: "colors"; colors: string[] }
  | { kind: "code"; text: string }
  | { kind: "image"; src: string };

/** One question the app's own agent is waiting on. */
export interface AskQuestion {
  header: string | null;
  question: string;
  why: string | null;
  options: AskOption[];
  multiSelect: boolean;
}

/** What the user did with one question: chosen values, or a skip. */
export interface AskReply {
  values: string[];
  skipped: boolean;
  /** "Remember this choice": saved to memory so future chats don't ask. */
  remember?: boolean;
}

/** The whole dialog's outcome, one entry per question in order. */
export interface AskAnswers {
  answers: AskReply[];
  cancelled: boolean;
  /** Nobody answered within the chosen wait; the recommended options were
   *  picked (Settings → "If I don't answer"). */
  timedOut?: boolean;
}

/** What the page says about itself with each heartbeat (see src-tauri/src/watchdog.rs). */
export interface PageStats {
  heapMb: number;
  nodes: number;
  segments: number;
  running: boolean;
  worstGapMs: number;
}

/** Improve's answer: a rewritten request, or questions to ask first. */
export interface ImproveReply {
  text?: string;
  questions?: { q: string; options: string[] }[];
}

let fingerprint: Promise<string | null> | null = null;
export function deviceFingerprint(): Promise<string | null> {
  fingerprint ??= invoke<string | null>("device_fingerprint").catch(() => null);
  return fingerprint;
}

/** One of the welcome's website templates: its label, a line about it and its whole page. */
export interface TemplateInfo {
  id: string;
  name: string;
  note: string;
  html: string;
}

export const api = {
  /** Fails with a message starting "exists:" when the folder is already
   *  there, unless `openExisting` says to open it instead. */
  createProject: (parent: string, name: string, openExisting = false) =>
    invoke<string>("create_project", { parent, name, openExisting }),
  /** The welcome's website templates, each with its whole page for the live thumbnail. */
  templateList: () => invoke<TemplateInfo[]>("template_list"),
  /** A New project that begins as one of them; answers the project's folder. */
  createProjectFromTemplate: (id: string) => invoke<string>("create_project_from_template", { id }),
  openProject: (path: string) => invoke<string>("open_project", { path }),
  currentProject: () => invoke<string | null>("current_project"),
  termOpen: (shell: "horma" | "devin", cols: number, rows: number, handoff: string | null = null) =>
    invoke<number>("term_open", { shell, cols, rows, handoff }),
  /** Whether that kind of session can start on this PC (Devin mode shows only when Devin is installed). */
  termAvailable: (shell: "horma" | "devin") => invoke<boolean>("term_available", { shell }),
  termWrite: (id: number, data: string) => invoke<void>("term_write", { id, data }),
  termResize: (id: number, cols: number, rows: number) => invoke<void>("term_resize", { id, cols, rows }),
  termClose: (id: number) => invoke<void>("term_close", { id }),
  termReset: () => invoke<void>("term_reset"),
  /** CLI -> Chat: the newest CLI session in the open project, as Markdown. */
  termCliTranscript: () => invoke<string>("term_cli_transcript"),
  /** Build battle (battle.rs): two copies of the open project, then keep one side or discard both. */
  battleStart: () => invoke<{ id: string; a: string; b: string }>("battle_start"),
  battleKeep: (id: string, winner: "a" | "b") => invoke<number>("battle_keep", { id, winner }),
  battleDiscard: (id: string) => invoke<void>("battle_discard", { id }),
  closeProject: () => invoke<void>("close_project"),
  projectList: () => invoke<ProjectInfo[]>("project_list"),
  projectsHome: () => invoke<string>("projects_home"),
  /** Why a project name would be refused, or null when it is fine. */
  checkProjectName: (parent: string | null, name: string) =>
    invoke<string | null>("check_project_name", { parent, name }),
  removeRecentProject: (path: string) =>
    invoke<ProjectInfo[]>("remove_recent_project", { path }),
  /** Put a folder on the list without opening it: a name in Projects, or a full path. Answers its path. */
  addProjectFolder: (folder: string) => invoke<string>("add_project_folder", { folder }),
  pinProject: (path: string, pinned: boolean) =>
    invoke<ProjectInfo[]>("pin_project", { path, pinned }),
  setProjectPrefs: (path: string, prefs: ProjectPrefs) =>
    invoke<ProjectInfo[]>("set_project_prefs", { path, prefs }),
  /** What the agent remembers: a project's notes, or the personal ones. */
  getMemory: (scope: "project" | "personal", path: string | null) =>
    invoke<MemoryView>("get_memory", { scope, path }),
  /** Saves the editor's text; `base` is what it opened with, so notes the AI
   *  saved meanwhile are kept. Resolves to how many were kept. */
  setMemory: (scope: "project" | "personal", path: string | null, text: string, base?: string) =>
    invoke<number>("set_memory", { scope, path, text, base: base ?? null }),
  projectSafetyHints: (path: string) =>
    invoke<ProjectSafetyHints>("project_safety_hints", { path }),
  renameProject: (path: string, name: string) =>
    invoke<ProjectInfo[]>("rename_project", { path, name }),
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  /** A picture file a reply shows: its full path, now allowed for display (chat-images.ts). */
  /** `project` is the chat's own folder (null: the workspace folder). */
  showImage: (path: string, project: string | null) => invoke<string>("show_image", { path, project }),
  /** What a path written in a reply names on this PC (path-links.ts). */
  pathTarget: (path: string, project: string | null) =>
    invoke<{ path: string; isDir: boolean } | null>("path_target", { path, project }),
  /** Show a path from a reply in File Explorer: a folder opens, a file is selected. */
  showPathInFolder: (path: string, project: string | null) =>
    invoke<void>("show_path_in_folder", { path, project }),
  /** Point a moved project at its new folder; its chats, name and pin follow. */
  relocateProject: (from: string, to: string) =>
    invoke<string>("relocate_project", { from, to }),
  /** Rename the project's folder on disk; returns the new path. */
  renameProjectFolder: (path: string, name: string) =>
    invoke<string>("rename_project_folder", { path, name }),
  /** A typed or pasted folder path, cleaned (quotes off) and checked; null
   *  when there is no such folder. */
  folderPath: (path: string) => invoke<string | null>("folder_path", { path }),
  /** A web search result's site logo as a data URL; null when the site has none. */
  siteIcon: (host: string) => invoke<string | null>("site_icon", { host }),
  /** The files and folders copied in Explorer (Ctrl+C); empty when none, or off Windows. */
  clipboardPaths: () => invoke<{ path: string; folder: boolean }[]>("clipboard_paths"),
  /** The window's title bar in these colours ("#rrggbb"); Windows 11 only. */
  paintTitleBar: (background: string, text: string, dark: boolean) =>
    invoke<void>("paint_title_bar", { background, text, dark }),
  linkPreview: (url: string) =>
    invoke<{ title: string; image: string | null; host: string } | null>("link_preview", { url }),
  /** The Windows folder picker; null when cancelled. */
  pickFolder: (title?: string, start?: string | null) =>
    invoke<string | null>("pick_folder", { title: title ?? null, start: start ?? null }),
  setApproval: (level: ApprovalLevel) => invoke<Settings>("set_approval", { level }),
  /** A busy diagram redrawn simpler by the chat's model; null when not possible. */
  simplifyDiagram: (code: string, provider?: string, model?: string) =>
    invoke<string | null>("simplify_diagram", {
      code,
      provider: provider ?? null,
      model: model ?? null
    }),
  /** Up to three next messages the house model thinks the person may send
   *  (empty when none fits): answers to a closing question, or one guess.
   *  Only suggestions - the app never sends one by itself. */
  suggestNextPrompt: (args: {
    asked: string[];
    replyEnd: string;
    provider?: string;
    model?: string;
  }) =>
    invoke<string[]>("suggest_next_prompt", {
      asked: args.asked,
      replyEnd: args.replyEnd,
      provider: args.provider ?? null,
      model: args.model ?? null
    }),
  /** Improve: the draft rewritten against the open project by the chat's
   *  house model; null when it cannot be (the app then adds only the details). */
  /** The rewrite, or (with `ask`) up to three questions for facts only the user has; null when neither came. */
  improvePrompt: (args: {
    draft: string;
    kind: string;
    project: string | null;
    provider?: string;
    model?: string;
    ask?: boolean;
  }) =>
    invoke<ImproveReply | null>("improve_prompt", {
      draft: args.draft,
      kind: args.kind,
      project: args.project,
      provider: args.provider ?? null,
      model: args.model ?? null,
      ask: args.ask ?? false
    }),
  setPromptSuggestions: (on: boolean) => invoke<void>("set_prompt_suggestions", { on }),
  setDiagrams: (on: boolean) => invoke<void>("set_diagrams", { on }),
  setDeviceAi: (on: boolean) => invoke<void>("set_device_ai", { on }),
  setReplyLength: (length: ReplyLength) => invoke<void>("set_reply_length", { length }),
  getSettings: () => invoke<Settings>("get_settings"),
    saveSettings: (patch: {
      provider: string;
      model: string;
      baseUrl?: string | null;
      maxIterations: number;
      theme?: string;
      permission?: string;
      workspaceDir?: string | null;
      agentMode?: AgentMode;
      reasoningEffort?: string;
      fastMode?: boolean;
      fusion?: boolean;
      keepRunningInTray?: boolean;
    }) => invoke<Settings>("save_settings", { ...patch }),
  saveApiKey: (provider: string, key: string) =>
    invoke<void>("save_api_key", { provider, key }),
  getApiKeyStatus: (provider: string) => invoke<boolean>("get_api_key_status", { provider }),
  /** Where one provider's credential comes from, for a connect row. */
  apiKeyState: (provider: string) =>
    invoke<ApiKeyState>("api_key_state", { provider }),
  clearApiKey: (provider: string) => invoke<void>("clear_api_key", { provider }),
  /**
   * The models a connected provider offers on the user's own key. Also the
   * key's check: a refused key rejects with the provider's refusal in words.
   */
  providerModels: (provider: string, key?: string) =>
    invoke<ListedModel[]>("provider_models", { provider, key: key ?? null }),
  /** The providers the user added by hand. */
  customProviders: () => invoke<CustomProvider[]>("custom_providers"),
  /** Adds or updates one; a key, when given, is saved with it. */
  saveCustomProvider: (provider: CustomProvider, key?: string) =>
    invoke<CustomProvider>("save_custom_provider", { provider, key: key ?? null }),
  /** Forgets one and its key. */
  removeCustomProvider: (id: string) => invoke<void>("remove_custom_provider", { id }),
  /** The key the account hands out; runs use it before the OS keyring. */
  setRuntimeKey: (provider: string, key: string | null) =>
    invoke<void>("set_runtime_key", { provider, key }),
  setBackupRoute: (
    provider: string | null,
    model: string | null,
    key: string | null,
    primaryFull: boolean
  ) => invoke<void>("set_backup_route", { provider, model, key, primaryFull }),
  /** The house names rerouted to other providers; an empty list clears them. */
  modsGet: () => invoke<ModsData>("mods_get"),
  modsSaveCommand: (previous: string | null, command: CustomCommand) =>
    invoke<CustomCommand>("mods_save_command", { previous, command }),
  modsDeleteCommand: (name: string) => invoke<void>("mods_delete_command", { name }),
  modsSaveMode: (mode: CustomMode) => invoke<CustomMode>("mods_save_mode", { mode }),
  modsDeleteMode: (id: string) => invoke<void>("mods_delete_mode", { id }),
  connectorsCatalog: () => invoke<ConnectorCatalogEntry[]>("connectors_catalog"),
  /** The gallery connectors the Chat side lists; hand-added ones are listed there too. */
  connectorsForChat: () => invoke<string[]>("connectors_for_chat"),
  connectorsList: () => invoke<ConnectorStatus[]>("connectors_list"),
  connectorsAdd: (catalog: string, values: Record<string, string>) =>
    invoke<{ id: string }>("connectors_add", { catalog, values }),
  connectorsRemove: (id: string) => invoke<void>("connectors_remove", { id }),
  connectorsSetEnabled: (id: string, on: boolean) => invoke<void>("connectors_set_enabled", { id, on }),
  connectorsRestart: (id: string) => invoke<void>("connectors_restart", { id }),
  /** Answers once the user has finished signing in in the browser (or gave up). */
  connectorsSignIn: (id: string) => invoke<void>("connectors_sign_in", { id }),
  connectorsSignOut: (id: string) => invoke<void>("connectors_sign_out", { id }),
  connectorsCancelSignIn: () => invoke<void>("connectors_cancel_sign_in"),
  brainStatus: () => invoke<BrainStatus>("brain_status"),
  brainPrepare: () => invoke<void>("brain_prepare"),
  brainGraphStatus: (project: string) => invoke<BrainBuild>("brain_graph_status", { project }),
  brainBuild: (project: string) => invoke<void>("brain_build", { project }),
  brainView: (project: string) => invoke<BrainGraph>("brain_view", { project }),
  brainFile: (project: string, path: string) => invoke<BrainFileDetail>("brain_file", { project, path }),
  skillsList: (project: string | null) => invoke<SkillInfo[]>("skills_list", { project }),
  skillsGet: (project: string | null, name: string) => invoke<SkillFull>("skills_get", { project, name }),
  skillsSave: (
    project: string | null,
    scope: string,
    name: string,
    description: string,
    instructions: string
  ) => invoke<SkillInfo>("skills_save", { project, scope, name, description, instructions }),
  skillsDelete: (project: string | null, scope: string, name: string) =>
    invoke<void>("skills_delete", { project, scope, name }),
  skillsSetEnabled: (project: string | null, scope: string, name: string, on: boolean) =>
    invoke<void>("skills_set_enabled", { project, scope, name, on }),
  skillsImport: (project: string | null, scope: string, source: string) =>
    invoke<SkillInfo>("skills_import", { project, scope, source }),
  /** Is the folder an Expo app (its package.json depends on "expo")? */
  expoDetect: (path: string) => invoke<boolean>("expo_detect", { path }),
  /** Start Expo in the project for Expo Go; tunnel for a phone off the Wi-Fi. */
  expoStart: (path: string, tunnel: boolean) => invoke<void>("expo_start", { path, tunnel }),
  expoStop: () => invoke<void>("expo_stop"),
  expoStatus: () => invoke<ExpoStatus>("expo_status"),
  setAliasRoutes: (
    routes: { aliasId: string; provider: string; model: string; key: string }[]
  ) => invoke<void>("set_alias_routes", { routes }),
  setAliasLabels: (
    entries: { aliasId: string; label: string; company: string | null }[]
  ) => invoke<void>("set_alias_labels", { entries }),
  setAliasMultiples: (entries: { aliasId: string; multiple: number }[]) =>
    invoke<void>("set_alias_multiples", { entries }),
  setAliasPaces: (entries: { aliasId: string; tps: number }[]) =>
    invoke<void>("set_alias_paces", { entries }),
  /** Whether a model's speed is measured from each call, not guessed from the screen. */
  measuresSpeed: (model: string) => invoke<boolean>("measures_speed", { model }),
  /** The dashboard's ladders and tok/s bands per house name; a list replaces the last. */
  setHouseSettings: (entries: HouseSettings[]) => invoke<void>("set_house_settings", { entries }),
  testConnection: (model?: string) => invoke<string>("test_connection", { model: model ?? null }),
  runAgent: (args: {
    sessionId: string;
    prompt: string;
    history: any[];
    profile?: string;
    attachments?: AttachmentInfo[];
    /** Model this chat is on; the run keeps it even if the picker moves on. */
    provider?: string;
    model?: string;
    compact?: boolean;
    /** A /swarm message: split this one job across helpers, sized to it. */
    swarm?: boolean;
    /** True when a paired phone sent this prompt: steps that change this PC
     *  then wait for a click at the desk. */
    remote?: boolean;
    /** The chat names its own project (`project`, null for none): the run
     *  works there whichever project is open on screen. */
    scoped?: boolean;
    project?: string | null;
    /** Fast mode on GPT 6.1 Sol: delivered fast, billed at twice the rate. */
    fast?: boolean;
    fusion?: boolean;
    /** The free names' free time: on (true), gone for today (false), unread. */
    freeTime?: boolean;
    /** The user's own mode, when one is picked. */
    customModeName?: string;
    customModeInstructions?: string;
    /** A Chat run (`profile: "chat"`) in a chat that already read a file on this PC. */
    chatReadLocal?: boolean;
    /** A Chat run's effort, picked in the Chat model menu. */
    chatEffort?: string;
    /** The Chat-side group the run's chat sits in; the engine reads its instructions and files. */
    chatGroup?: string;
    /** A Chat-side Research report and its length; the engine ignores it on any other run. */
    research?: ResearchLength;
    /** Citation style for a Chat-side Research report; defaults to APA. */
    citationStyle?: CitationStyle;
    /** Temporary private chat: never reads or writes memory notes. */
    ephemeral?: boolean;
  }) =>
    invoke<void>("run_agent_cmd", {
      args: {
        ...args,
        attachments: (args.attachments ?? []).map(({ previewDataUrl, ...rest }) => rest)
      }
    }),
  /** Native multi-select "attach files" dialog. */
  pickFiles: () => invoke<AttachmentInfo[]>("pick_files"),
  /** The same dialog: the first chosen file's path, not an attached copy. */
  pickFilePath: () => invoke<string | null>("pick_file_path"),
  /** The same dialog: every chosen file's path. */
  pickFilePaths: () => invoke<string[]>("pick_file_paths"),
  /** Attach files that already exist on disk (drag and drop, or a path). */
  attachFiles: (paths: string[]) => invoke<AttachmentInfo[]>("attach_files", { paths }),
  /** Store bytes from the clipboard: a pasted image or a copied file. */
  saveAttachment: (name: string, dataBase64: string) =>
    invoke<AttachmentInfo>("save_attachment", { name, dataBase64 }),
  /**
   * Store the clipboard's picture, read by the app itself; null when it holds
   * none. Linux only: its webview passes a pasted picture on as nothing.
   */
  pasteClipboardImage: () => invoke<AttachmentInfo | null>("paste_clipboard_image"),
  /**
   * Let the chat's player stream one attached media file. Media kinds only,
   * and the path must exist; safe to call again for a restored thread.
   */
  allowMedia: (path: string) => invoke<boolean>("allow_media", { path }),
  /** The screens and windows the phone's live view can watch. */
  screenSources: () => invoke<ScreenSource[]>("screen_sources"),
  /** One downscaled JPEG frame of a screen or window. */
  screenFrame: (source: string, maxWidth: number, quality: number) =>
    invoke<ScreenFrame>("screen_frame", { source, maxWidth, quality }),
  /** Only the tiles that changed since the last call; the whole picture first, every 10 s, or with `full`. */
  screenTiles: (source: string, maxWidth: number, quality: number, full: boolean) =>
    invoke<ScreenTiles>("screen_tiles", { source, maxWidth, quality, full }),
  /**
   * One frame of the app's own preview window: the window's chrome, with the
   * page's browser view painted back over its stage when one is showing.
   */
  previewShot: (args: {
    rect: ShotRect;
    viewport: { width: number; height: number };
    stage: ShotRect | null;
    maxWidth: number;
  }) => invoke<ScreenFrame>("preview_shot", args),
  /** Stop one chat's run; with no id, stop every run. */
  /** The page is alive, showing this chat (see src-tauri/src/watchdog.rs). */
  uiBeat: (chat: string | null, project: string | null, stats: PageStats) =>
    invoke<void>("ui_beat", { chat, project, stats }),
  /** After the watchdog reloaded a stuck window: the chat that was on screen, and
   *  whether its run was still going (it keeps working through the reload).
   *  `restarted`: the whole app hung and restarted itself instead. */
  uiRecovered: () =>
    invoke<{ chat: string | null; project: string | null; running: boolean; restarted: boolean } | null>(
      "ui_recovered"
    ),
  runActive: (sessionId: string) =>
    Promise.all([
      invoke<boolean>("run_active", { sessionId }),
      invoke<boolean>("bridge_active", { sessionId }).catch(() => false)
    ]).then(([own, bridge]) => own || bridge),
  /** How often the window's own thread answered late since the last ask: count and worst, in ms. */
  hostStalls: () => invoke<{ count: number; worstMs: number }>("host_stalls"),
  /** The newest recovery records (what the page looked like before it froze). */
  uiRecoveryLog: (count?: number) => invoke<Record<string, unknown>[]>("ui_recovery_log", { count: count ?? null }),
  /** Stops the app's own run and a Bridge turn alike (no id: every run). */
  stopAgent: (sessionId?: string) =>
    Promise.all([
      invoke<void>("stop_agent", { sessionId: sessionId ?? null }),
      invoke<void>("bridge_stop", { sessionId: sessionId ?? null }).catch(() => undefined)
    ]).then(() => undefined),
  /** The coding agents installed on this PC (Bridge). */
  bridgeAgents: () => invoke<Array<{ id: string; driver: string; name: string; version: string | null }>>("bridge_agents"),
  /** Bridge "Separate copy" (bridge/copies.rs): whether a folder can have one - a git project with a commit. */
  bridgeCopyPossible: (folder: string) => invoke<boolean>("bridge_copy_possible", { folder }),
  /** Make a chat's copy of `folder` (or find the one it has): where the agent works, and files changed. */
  bridgeCopyStart: (folder: string, chat: string) =>
    invoke<{ path: string; changed: number }>("bridge_copy_start", { folder, chat }),
  bridgeCopyStatus: (chat: string) => invoke<{ path: string; changed: number }>("bridge_copy_status", { chat }),
  /** Apply the copy's changes to the real folder and remove the copy; how many files changed. */
  bridgeCopyKeep: (chat: string) => invoke<number>("bridge_copy_keep", { chat }),
  bridgeCopyDiscard: (chat: string, force?: boolean) =>
    invoke<void>("bridge_copy_discard", force ? { chat, force } : { chat }),
  /** Local web servers Bridge chats' agents started (dev servers), for the side panel. */
  bridgeLocalServers: () =>
    invoke<Array<{ sessionId: string; port: number; url: string; process: string; pid: number }>>("bridge_local_servers"),
  /** The models an agent offers (asked once per app run; again with `refresh`). */
  bridgeModels: (agent: string, refresh = false) =>
    invoke<Array<{ value: string; label: string; description: string; efforts: string[]; fast: boolean }>>(
      "bridge_models",
      { agent, refresh }
    ),
  /**
   * One Bridge turn; resolves when it ends, with the agent's own session id.
   * The chat's agent process stays open between turns; a new model, effort
   * or speed reaches it live.
   */
  bridgeRun: (args: {
    sessionId: string;
    agent: string;
    prompt: string;
    cwd: string;
    resume: string | null;
    mode: "ask" | "auto" | "full" | "plan";
    model: string | null;
    effort: string | null;
    fast: boolean;
  }) => invoke<string | null>("bridge_run", args),
  /** Every Bridge provider set up, checked (again with `refresh`). */
  bridgeProviders: (refresh = false, includeUsage = false) =>
    invoke<ProviderStatus[]>("bridge_providers", { refresh, includeUsage }),
  /** Save the Bridge providers; resolves with what was kept. */
  bridgeSaveProviders: (list: ProviderInstance[]) => invoke<ProviderInstance[]>("bridge_save_providers", { list }),
  /** Every driver a Bridge provider can be added for. */
  bridgeDrivers: () => invoke<BridgeDriver[]>("bridge_drivers"),
  /** Update a provider with its own updater, or npm when it has none. */
  bridgeUpdate: (agent: string) => invoke<string>("bridge_update", { agent }),
  /** Start signing a Bridge provider in; a terminal method streams `bridge-auth-data`, every flow ends with `bridge-auth-end`. */
  bridgeSignIn: (instance: string, method: string | null, cols: number, rows: number) =>
    invoke<{ flow: number; kind: "terminal" | "agent" }>("bridge_sign_in", { instance, method, cols, rows }),
  bridgeAuthInput: (flow: number, data: string) => invoke<void>("bridge_auth_input", { flow, data }),
  bridgeAuthResize: (flow: number, cols: number, rows: number) => invoke<void>("bridge_auth_resize", { flow, cols, rows }),
  bridgeAuthCancel: (flow: number) => invoke<void>("bridge_auth_cancel", { flow }),
  bridgeSignOut: (instance: string) => invoke<string>("bridge_sign_out", { instance }),
  /** End a Bridge chat's agent process (the chat was deleted or archived). */
  bridgeClose: (sessionId: string) => invoke<void>("bridge_close", { sessionId }).catch(() => undefined),
  /**
   * Hand a message to a run that is already working. True when a live run
   * took it: it joins the conversation at the model's next step and comes
   * back as a `steered` event. False means nothing was running, and the
   * caller should send it the ordinary way instead.
   */
  steerAgent: (args: {
    sessionId: string;
    id: string;
    prompt: string;
    attachments?: AttachmentInfo[];
  }) =>
    invoke<boolean>("steer_agent", {
      sessionId: args.sessionId,
      id: args.id,
      prompt: args.prompt,
      attachments: (args.attachments ?? []).map(({ previewDataUrl, ...rest }) => rest)
    }),
  workspaceTree: (folder?: string | null) => invoke<WorkspaceNode>("workspace_tree", folder ? { folder } : {}),
  readFilePreview: (path: string, folder?: string | null) =>
    invoke<string>("read_file_preview", folder ? { path, folder } : { path }),
  previewRoute: (path: string) => invoke<string | null>("preview_route", { path }),
  previewServerUrl: () => invoke<string | null>("preview_server_url"),
  restoreCheckpoint: (sessionId: string) =>
    invoke<number>("restore_checkpoint", { sessionId }),  /** Pin, archive or group a chat (or undo any); leave a flag out to keep it. A group of "" takes it out of its group. */
  setThreadFlags: (
    project: string | null,
    id: string,
    flags: { pinned?: boolean; archived?: boolean; group?: string },
    side?: "chat" | "bridge"
  ) =>
    invoke<{ pinned: boolean; archived: boolean; group?: string }>("set_thread_flags", {
      project,
      id,
      pinned: flags.pinned ?? null,
      archived: flags.archived ?? null,
      group: flags.group ?? null,
      side
    }),
  /** The Chat side's groups, in the order its list shows them. */
  chatGroups: () => invoke<ChatGroup[]>("chat_groups"),
  /** Save the Chat side's groups whole; answers them as kept. A chat whose group is gone goes back to the list. */
  setChatGroups: (groups: ChatGroup[]) => invoke<ChatGroup[]>("set_chat_groups", { groups }),
  /** A Chat group's files, by name. */
  chatGroupFiles: (group: string) => invoke<GroupFile[]>("chat_group_files", { group }),
  /** Copy picked files into a Chat group: its files now, and a line for each file left out. */
  addChatGroupFiles: (group: string, paths: string[]) =>
    invoke<{ files: GroupFile[]; refused: string[] }>("add_chat_group_files", { group, paths }),
  /** Remove one file from a Chat group; answers the files left. */
  removeChatGroupFile: (group: string, name: string) => invoke<GroupFile[]>("remove_chat_group_file", { group, name }),
  /** Copy a chat into a new one in the same workspace; answers the new id. */
  forkThread: (project: string | null, id: string, side?: "chat" | "bridge") =>
    invoke<string>("fork_thread", { project, id, side }),
  /** `side: "chat"` is the Chat side's own list (no project); leave it out for the Code side. */
  listThreads: (project: string | null, side?: "chat" | "bridge") =>
    invoke<ThreadMeta[]>("list_threads", { project, side }),
  /** The chats in a list whose messages hold `query`, with the words around the match. */
  searchThreads: (project: string | null, query: string, side?: "chat" | "bridge") =>
    invoke<ThreadHit[]>("search_threads", { project, side, query }),
  loadThread: (project: string | null, id: string, side?: "chat" | "bridge") =>
    invoke<any>("load_thread", { project, id, side }),
  saveThread: (project: string | null, thread: any, side?: "chat" | "bridge") =>
    invoke<void>("save_thread", { project, thread, side }),
    deleteThread: (project: string | null, id: string, side?: "chat" | "bridge") =>
      invoke<void>("delete_thread", { project, id, side }),
    renameThread: (project: string | null, id: string, title: string, side?: "chat" | "bridge") =>
      invoke<void>("rename_thread", { project, id, title, side }),
    deleteAllThreads: (project: string | null, side?: "chat" | "bridge") =>
      invoke<number>("delete_all_threads", { project, side }),
    browseDirs: (path?: string | null) =>
      invoke<DirListing>("browse_dirs", { path: path ?? null }),
    createFolder: (parent: string, name: string) =>
      invoke<string>("create_folder", { parent, name }),
    imageDataUrl: (path: string) => invoke<string>("read_image_data_url", { path }),
    /** A fitted, lighter copy for the chat to draw (the full file stays on disk). */
    imagePreview: (path: string) => invoke<string>("read_image_preview", { path }),
    /** The image editor: the object under the clicked points (fractions of the picture), as a PNG mask data URI. */
    imageSelect: (path: string, points: { x: number; y: number; keep: boolean }[], tool = "sam2", text = "") =>
      invoke<string>("image_select", { path, points, tool, text }),
    /** Change the selected object; resolves to the new picture's path, and
     *  whether the whole picture changed (a move or a swap). */
    imageEdit: (path: string, mask: string, prompt: string) =>
      invoke<{ path: string; whole: boolean }>("image_edit", { path, mask, prompt }),
    /** Take the selected object out; resolves to the new picture's path. */
    imageErase: (path: string, mask: string) => invoke<string>("image_erase", { path, mask }),
    /** Words from a short microphone recording (base64 webm or ogg). */
    transcribeAudio: (base64: string, mime: string, language?: string) =>
      invoke<string>("transcribe_audio", {
        base64,
        mime,
        // No language at all means English on the server.
        language: language || null
      }),
    /** Set the system-wide hold-to-talk shortcut mode (0=off, 1=RCtrl, 2=RAlt, 3=Ctrl+Shift+Space). */
    dictationSetHotkey: (mode: number) => invoke<void>("dictation_set_hotkey", { mode }),
    /** Type spoken words into the currently focused window anywhere on the desktop. */
    dictationTypeText: (text: string) => invoke<void>("dictation_type_text", { text }),
    /** The image and video models the shared accounts offer (src-tauri/src/media.rs). */
    studioModels: () =>
      invoke<Array<{ id: string; name: string; kind: string; label: string }>>("studio_models"),
    pickStudioModel: (id: string | null) => invoke<void>("pick_studio_model", { id }),
  /** Windows' own recognizer: words arrive as `speech://words` events. Throws "privacy" when its switch is off. */
  speechStart: () => invoke<number>("speech_start"),
  speechStop: () => invoke<void>("speech_stop"),
  speechCancel: () => invoke<void>("speech_cancel"),
    copyImage: (path: string) => invoke<void>("copy_image_to_clipboard", { path }),
    /** The system's "Save as" for text the app made; the saved path, or null when cancelled. */
    saveTextAs: (text: string, suggestedName: string, title: string) =>
      invoke<string | null>("save_text_as", { text, suggestedName, title }),
    /** An answer's Markdown saved as a Word document; the saved path, or null when cancelled. */
    saveWordAs: (markdown: string, suggestedName: string) =>
      invoke<string | null>("save_word_as", { markdown, suggestedName }),
    /** An answer's Markdown saved as PowerPoint slides (.pptx); the saved path, or null when cancelled. */
    savePptxAs: (markdown: string, suggestedName: string) =>
      invoke<string | null>("save_pptx_as", { markdown, suggestedName }),
    /** An answer's Markdown saved as an Excel workbook (.xlsx); the saved path, or null when cancelled. */
    saveXlsxAs: (markdown: string, suggestedName: string) =>
      invoke<string | null>("save_xlsx_as", { markdown, suggestedName }),
    saveImageAs: (source: string, suggestedName?: string | null) =>
      invoke<string | null>("save_image_as", {
        source,
        suggestedName: suggestedName ?? null
      }),
    usageSummary: () => invoke<UsageSummary>("usage_summary"),
    /** Each model's usage rate as the meter charges it (1 = the base model). */
    usageRates: (models: string[]) => invoke<Record<string, number>>("usage_rates", { models }),
    setPlan: (plan: string) => invoke<Settings>("set_plan", { plan }),
    /** Drop locally stored usage older than the account's admin reset. */
    keepUsageAfter: (cutoffMs: number, resetAt: string) =>
      invoke<void>("usage_keep_after", { cutoffMs, resetAt }),
    /** Apply the usage level an admin set from the dashboard. */
    usageApplySet: (setAt: string, pct: number) =>
      invoke<void>("usage_apply_set", { setAt, pct }),
    /**
     * Point local usage at this account, so one login never shows the
     * previous account's windows. `null` means signed out.
     */
    usageSetAccount: (account: string | null) =>
      invoke<void>("usage_set_account", { account }),
    /**
     * This machine's own weekly window, and the part of it the account has not
     * counted yet. The delta to report comes from here: the panel's number is
     * the account's window, which already holds every machine's spending. The
     * key and `at` are the retry stamp: send them back with the report and the
     * mark so a lost reply cannot double-count.
     */
    usageReportDue: () =>
      invoke<{
        used: number;
        due: number;
        at: number;
        key: string;
        /** Cap-weighted tokens per model since the last landed report. */
        models: ServerModelUsage[];
        /** More is owed after this piece: send the next once it lands. */
        more: boolean;
      }>("usage_report_due"),
    /** The account has counted `used` tokens of this machine's window, the last at `at`. */
    usageMarkReported: (used: number, at: number) =>
      invoke<void>("usage_mark_reported", { used, at }),
    /**
     * Adopt the account's windows, as the website computed them, and get the
     * summary back. This is what makes the app and the account page agree.
     */
    usageSetServer: (
      used: number,
      limit: number,
      resetsAt: number | null,
      fiveHourUsed: number,
      fiveHourLimit: number,
      fiveHourResetsAt: number | null,
      models: ServerModelUsage[]
    ) =>
      invoke<UsageSummary>("usage_set_server", {
        used,
        limit,
        resetsAt,
        fiveHourUsed,
        fiveHourLimit,
        fiveHourResetsAt,
        models,
      }),
    /** Signed out: forget the account's window. */
    usageClearServer: () => invoke<void>("usage_clear_server"),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  /** The computer's name, for the account page's device list; "" when unknown. */
  computerName: () => invoke<string>("computer_name"),
  /** A step's caption for the corner of the chat's Chrome tab; "" ends the run's captions there. */
  chromeCaption: (sessionId: string, text: string) => invoke<void>("chrome_caption", { sessionId, text }),
  /** One message to the extension's side panel in Chrome; nothing waits on it. */
  chromePanel: (message: Record<string, unknown>) => invoke<void>("chrome_panel", { message }),
  /** The Chrome card's button: the extension's store page in Chrome, or (store false) just Chrome. */
  chromeOpen: (store: boolean) => invoke<void>("chrome_open", { store }),
  /** The card's "Not now": waiting Chrome steps give up, and the next few minutes' do not ask again. */
  chromeSkip: () => invoke<void>("chrome_skip"),
  /** Whether the signed-in extension is on the account's channel (src/chrome-relay.ts). */
  chromeCloud: (online: boolean) => invoke<void>("chrome_cloud", { online }),
  /** A frame the extension sent on the account's channel. */
  chromeCloudFrame: (frame: unknown) => invoke<void>("chrome_cloud_frame", { frame }),
  /** Answer a pending computer-use request that the browser pane performed. */
  browserResult: (id: string, ok: boolean, result?: unknown, error?: string | null) =>
    invoke<void>("browser_result", { id, ok, result: result ?? null, error: error ?? null }),
  /** Snapshot the app's own window as a PNG data URL, for pane screenshots. */
  capturePanePng: () => invoke<string>("capture_pane_png"),
  /** Answer a question a delegated run is waiting on. */
  respondPiUi: (id: string, answer: PiUiAnswer) =>
    invoke<void>("pi_ui_response", { id, answer }),
  /** Answer the app's own agent, which is waiting on an `ask_user` dialog. */
  agentAnswer: (id: string, answer: AskAnswers) =>
    invoke<boolean>("agent_answer", { id, answer }),
  /** Settings → "If I don't answer": 0, 2, 5, 10 or 30 minutes. */
  setAskWait: (minutes: number) => invoke<void>("set_ask_wait", { minutes }),
  setSwarmWorkers: (workers: number, auto = false) => invoke<void>("set_swarm_workers", { workers, auto }),
  /** Decide a waiting step: from this machine's card, or for a Bridge chat
   *  from the paired phone while Phone access allows it. `remember` waves
   *  the rest of that reply through, until the run ends. */
  agentConfirm: (id: string, allow: boolean, remember: boolean) =>
    // A Bridge agent's request has its own id; whichever run waits on it takes the answer.
    Promise.all([
      invoke<boolean>("agent_confirm", { id, allow, remember }),
      invoke<boolean>("bridge_answer", { requestId: id, allow }).catch(() => false)
    ]).then(([own, bridge]) => own || bridge),
  /** The pane's real browser view: one remote page at a time, driven natively. */
  paneBrowserOpen: (url: string, x: number, y: number, width: number, height: number) =>
    invoke<void>("pane_browser_open", { url, x, y, width, height }),
  paneBrowserBounds: (x: number, y: number, width: number, height: number) =>
    invoke<void>("pane_browser_bounds", { x, y, width, height }),
  paneBrowserNavigate: (url: string) => invoke<void>("pane_browser_navigate", { url }),
  paneBrowserHistory: (action: "back" | "forward" | "reload") =>
    invoke<void>("pane_browser_history", { action }),
  paneBrowserDevices: () => invoke<PaneDevice[]>("pane_browser_devices"),
  /**
   * Show the pane's page as a device - a phone or a tablet - or as a desktop
   * again. `width`/`height` are the pixels the pane could actually give the
   * frame, so the page's viewport matches its rectangle exactly.
   */
  paneBrowserDevice: (device: string, width: number, height: number) =>
    invoke<void>("pane_browser_device", { device, width, height }),
  paneBrowserVisible: (visible: boolean) => invoke<void>("pane_browser_visible", { visible }),
  paneBrowserClose: () => invoke<void>("pane_browser_close"),
  /** Silence the remote page (or let it be heard again) without unloading it. */
  paneBrowserMuted: (muted: boolean) => invoke<void>("pane_browser_muted", { muted }),
  /** Match the pane's browser view background and color scheme to the app's theme ("#rrggbb"). */
  paneBrowserTheme: (background: string, dark: boolean) =>
    invoke<void>("pane_browser_theme", { background, dark }),
  paneBrowserPng: () => invoke<string>("pane_browser_png"),
  paneBrowserPaused: (paused: boolean) => invoke<void>("pane_browser_paused", { paused }),
  /** The owner's phone acting on the preview's page ("Take the wheel"), at page pixels. */
  paneBrowserRemoteInput: (
    kind: "tap" | "type" | "key" | "scroll",
    args: { x?: number; y?: number; text?: string; dy?: number }
  ) =>
    invoke<unknown>("pane_browser_remote_input", {
      kind,
      x: args.x ?? null,
      y: args.y ?? null,
      text: args.text ?? null,
      dy: args.dy ?? null
    }),
  lanLinkOpen: (url: string) => invoke<{ url: string; expiresAt: number }>("lan_link_open", { url }),
  lanLinkClose: () => invoke<void>("lan_link_close"),
  /** The AI stopped driving: the pane's own file pickers go back to the user. */
  paneBrowserRelease: () => invoke<void>("pane_browser_release"),
  paneBrowserOverlay: (visible: boolean) => invoke<void>("pane_browser_overlay", { visible }),
  paneBrowserState: () =>
    invoke<{ ready: boolean; url: string; title: string }>("pane_browser_state"),
  /** Arm or disarm the design-mode element picker in the pane's page. */
  paneDesignSet: (on: boolean) => invoke<void>("pane_design_set", { on }),
  /** The picker's hover and the elements picked since the last poll. */
  paneDesignPoll: () =>
    invoke<{
      hover: DesignSnapshot | null;
      picked: DesignSnapshot[] | null;
      /** Where the deciding click landed, in the page's pixels, and its width. */
      at?: { x: number; y: number; vw: number } | null;
    } | null>(
      "pane_design_poll"
    ),
  /** The picked element's own pixels, cropped from the live page. */
  paneDesignShot: (x: number, y: number, width: number, height: number) =>
    invoke<{ png: string }>("pane_design_shot", { x, y, width, height }),
  debugLog: (message: string) => invoke<void>("debug_log", { message }).catch(() => {}),
  /** True when Windows started the app for the tray (`--tray`): the window
   *  must stay hidden until the tray opens it. */
  startedInTray: () => invoke<boolean>("started_in_tray").catch(() => false),
  /** What the app knows about full-potential computer use right now. */
  fullControlStatus: () =>
    invoke<{
      /** The user turned it on. */
      enabled: boolean;
      /** The one-time card has been answered. */
      prompted: boolean;
      /** This copy holds administrator rights. */
      elevated: boolean;
      /** Everything is in place for the hands to work. */
      ready: boolean;
      /** Why no consent can give the hands here (a Wayland desktop); null on Windows. */
      missing: string | null;
      /** The key that stops a run when it is not plain Esc (a Wayland desktop's
       *  shortcut, "Shift+Esc" until the desktop names it); null elsewhere. */
      stopKey: string | null;
      /** What marks the screen when it is not the frame (a Wayland desktop's
       *  own remote-control sign); null elsewhere. */
      sign: string | null;
    }>("full_control_status"),
  /**
   * Turn full potential on. Windows asks for its consent (which is why this
   * can take a moment and can be declined), and the app then restarts itself
   * elevated; every later start asks again. `status` is "on", "declined",
   * "restarting" or "error".
   */
  enableFullControl: () =>
    invoke<{ status: string; message?: string }>("full_control_enable"),
  /** Turn it off: the setting stops the driving at once. */
  disableFullControl: () =>
    invoke<{ status: string; taskRemoved?: boolean }>("full_control_disable"),
  /** Remember the one-time card was answered, so it is never shown twice. */
  controlPromptSeen: () => invoke<void>("control_prompt_seen"),
  /** The takeover frame's clock: where the pointer is, in its own pixels, and
   *  whether a click just landed. Called by the frame page alone. */
  cuCursor: () =>
    invoke<{
      engaged: boolean;
      x: number;
      y: number;
      clicks: number;
      clickX: number;
      clickY: number;
    }>("cu_cursor").catch(() => null),
  /** The frame page painted; only now may the system cursor hide. */
  cuReady: () => invoke<void>("cu_ready").catch(() => {}),
  /** A phone takes control: banner and frame on every screen, the AI held
   *  out, real Esc and mouse watched. Needs full potential. */
  phoneControlBegin: (deviceName: string) => invoke<void>("phone_control_begin", { deviceName }),
  /** The phone lets go: every key and button released, banner gone. Safe twice. */
  phoneControlEnd: () => invoke<void>("phone_control_end"),
  /** One phone input (the decrypted event without `seq`) on `source`
   *  ("monitor:<id>" or "window:<id>"), exactly where it was tapped. */
  phoneInput: (source: string, event: unknown) => invoke<void>("phone_input", { source, event }),
  /** Lock the computer when a phone session ends that way. */
  phoneLockComputer: () => invoke<void>("phone_lock_computer"),
  /** Device tab: hosts and their emulators/simulators (starts the hub on first use). */
  deviceList: (hostId?: string) => invoke<DeviceList>("device_list", { hostId: hostId ?? null }),
  /** Download the Android emulator (and Node.js if missing) and make a phone, in the background. */
  deviceAndroidSetup: () => invoke<void>("device_android_setup"),
  deviceAndroidSetupStatus: () => invoke<AndroidSetupStatus>("device_android_setup_status"),
  /** Windows: turn on Windows Hypervisor Platform (Windows asks for admin). */
  deviceAndroidSpeedup: () => invoke<void>("device_android_speedup"),
  /** Where the Device tab reaches one host's hub, and its token. */
  deviceConnection: (hostId: string) => invoke<DeviceConnection>("device_connection", { hostId }),
  deviceBoot: (hostId: string, deviceId: string) => invoke<DeviceInfo>("device_boot", { hostId, deviceId }),
  deviceShutdown: (hostId: string, deviceId: string) => invoke<void>("device_shutdown", { hostId, deviceId }),
  /** The device's screen as a PNG in Downloads; returns its path. */
  deviceSaveScreenshot: (hostId: string, deviceId: string, name: string) =>
    invoke<string>("device_save_screenshot", { hostId, deviceId, name }),
  deviceHostAdd: (label: string, target: string, port: number | null, identityFile: string | null) =>
    invoke<DeviceHostInfo>("device_host_add", { label, target, port, identityFile }),
  deviceHostRemove: (hostId: string) => invoke<void>("device_host_remove", { hostId }),
  /** One agent-device command for the Device tab's own buttons (its "panel" session). */
  deviceAgent: (hostId: string, deviceId: string, args: string[]) => invoke<string>("device_agent", { hostId, deviceId, args }),
  /** A 3D phone model's bytes (Expo's, installed on first use). */
  deviceModel: async (file: string): Promise<ArrayBuffer> => {
    // Raw bytes arrive as an ArrayBuffer over Tauri's fast channel, but as a
    // plain list of numbers when it falls back to postMessage; the 3D loader
    // reads anything that is not an ArrayBuffer as glTF JSON and fails.
    const bytes = await invoke<ArrayBuffer | ArrayLike<number>>("device_model", { file });
    return bytes instanceof ArrayBuffer ? bytes : Uint8Array.from(bytes).buffer;
  },
  /** A Device tab screen recording into Downloads; returns the saved path. */
  deviceSaveRecording: (name: string, bytes: Uint8Array) =>
    invoke<string>("device_save_recording", bytes, { headers: { "X-File-Name": encodeURIComponent(name) } }),
  /** An iOS simulator in its own window (Mac and Linux cannot show it inline). */
  deviceOpenWindow: (hostId: string, deviceId: string, name: string) =>
    invoke<void>("device_open_window", { hostId, deviceId, name }),
  /** The phone's text onto this computer's clipboard (plain text; live session only). */
  phoneClipSet: (text: string) => invoke<void>("phone_clip_set", { text }),
  /** This computer's clipboard as plain text ("" when it holds none). */
  phoneClipGet: () => invoke<string>("phone_clip_get"),
  /** A file from the phone into Downloads under a free name; returns the name used. */
  phoneSaveDownload: (name: string, dataBase64: string) =>
    invoke<string>("phone_save_download", { name, dataBase64 }),
    piStatus: () => invoke<PiStatus>("pi_status"),
    piInstall: (source: string) => invoke<string>("pi_install_package", { source }),
    piRemove: (source: string) => invoke<string>("pi_remove_package", { source }),
    /** The most downloaded pi.dev packages, bundled with the app. */
    piCatalog: () => invoke<PiCatalog>("pi_catalog"),
    /** Install several packages at once; each result is reported separately. */
    piInstallMany: (sources: string[]) =>
      invoke<{ results: Array<{ source: string; ok: boolean; error?: string }> }>(
        "pi_install_many",
        { sources }
      )
  };
