import "./polyfills";
import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import {
  api,
  deviceFingerprint,
  FUSION_FULL_MESSAGE,
  isFreeHaikuStop,
  LIMIT_STOP_MESSAGE,
  type AgentEvent,
  type AgentMode,
  type ApprovalLevel,
  type ReplyLength,
  type ProjectInfo,
  type AskAnswers,
  type AskQuestion,
  type AttachmentInfo,
  type PiUiRequest,
  type RunErrorCode,
  type Settings,
  type ThreadMeta,
  type ChatGroup,
  type GroupFile,
  type UsageSummary,
  type UsageWindow
} from "./ipc";
import { runErrorBlocks, runErrorCard, type RunErrorAction } from "./run-errors";
import {
  Chat,
  type AnsweredPair,
  type ChatMessageView,
  type GoalView,
  type NoticeContent,
  type QueuedMessage,
  type ToolSegment,
  splitPasted,
  SEALS_SEND,
  SLASH_COMMANDS
} from "./components/chat";
import { isSwarmCommand, swarmRefusal } from "./components/swarm-command";
import {
  mountBoostShop,
  openBalancePanel,
  openBoostingPanel,
  pullWalletFeatures,
  type ShopStart,
  type WalletFeatures
} from "./components/boosts";
import { RESERVE_BASE, fitAfterRefresh, fitMessage, isPeak, reportFits, type CitationStyle, type ResearchLength } from "./components/research";
import { SESSION_DRAG, Sidebar } from "./components/sidebar";
import { ChatModelMenu } from "./components/chat-model-menu";
import { DocEditor, type DocState, type PendingDocEdit } from "./components/doc-editor";
import { extractDocUpdate, findSelectionRange, spliceEdit } from "./components/doc-editor-logic";
import { ConnectorsMenu } from "./components/connectors-menu";
import {
  BRIDGE_REMOTE_PREFIX,
  CHAT_REMOTE_SCOPE,
  chatRunArgs,
  loadChatEffort,
  effortKey,
  loadModelEfforts,
  saveModelEfforts,
  loadSide,
  publishes,
  publishesToPhone,
  saveChatEffort,
  saveSide,
  type Side
} from "./side";
import {
  BRIDGE_EMPTY_LINE,
  bridgeModeFor,
  bridgePhoneOk,
  fitSelection,
  loadBridgeAgent,
  loadBridgeSelection,
  loadBridgeSelectionFor,
  pickAgent,
  saveBridgeAgent,
  saveBridgeSelection,
  saveBridgeSelectionFor,
  selectionLabel,
  type BridgeAgent,
  type BridgeModel,
  type BridgeSelection,
  type UsageLimits
} from "./bridge";
import { handoffPrompt, hasConversation } from "./bridge-handoff";
import { bridgeMark, bridgeWelcomeMarks, BridgePicker } from "./components/bridge-picker";
import {
  checkAgentLimits,
  invalidateUsageCache,
  knownAgentLimits,
  onAgentLimitsChange,
  openUsage,
  refreshProviderLimits,
  setPlanHistoryLoader,
  setPlanUsage,
  setUsageSourcePicker,
  usageButton
} from "./components/usage-window";
import { phoneLimits, phoneRefreshWait, withLastKnown } from "./plan-usage";
import { askText, confirmAction, editNotes, manageFiles } from "./components/confirm";
import { CHAT_IDEAS } from "./components/chat-ideas";
import { editProtectedFolders } from "./components/protected-folders";
import { askUser } from "./components/ask-dialog";
import { isReadFirst } from "./components/video-choices";
import { askQuestions } from "./components/ask-questions";
import { Workspace } from "./components/workspace";
import { TerminalPanel } from "./components/terminal-panel";
import { chatHandoff, utf8Base64 } from "./components/handoff";
import { BattleBar, openBattleDialog, type BattleModel, type BattleSide } from "./components/battle";
import { PiPanel } from "./components/pi";
import { SettingsModal } from "./components/settings";
import { showControlCard } from "./components/control-card";
import { showFullPowerCard } from "./components/full-power-card";
import { showChromeCard, type ChromeCard } from "./components/chrome-card";
import { clearCaption, feedCaption } from "./components/cu-captions";
import { reportFreeze, reportSlowStop, SLOW_STOP_MS, startPerfReports } from "./perf-reports";
import { createRunGuard } from "./run-guard";
import { CONTROL_ASKER, HAS_DESKTOP_CONTROL, IS_LINUX, IS_WINDOWS, learnControl } from "./platform";
import { configureDiagramActions, redrawDiagrams } from "./components/diagrams";
import { renderMarkdown, setDiagramsOn } from "./components/markdown";
import { readAloud } from "./components/read-aloud";
import { applyThemeColor, installThemeColor, toggleAppearance } from "./components/theme-color";
import {
  TRY_COMPUTER_USE_PROMPT,
  announcementSeen,
  showComputerUseAnnouncement
} from "./components/cu-announcement";
import { boostTourSeen, showBoostTour, showWelcomeTour, tourOpen, tourSeen } from "./components/welcome-tour";
import {
  ANNOUNCED_MODEL,
  modelAnnouncementSeen,
  showModelAnnouncement
} from "./components/model-announcement";
import { ProjectBrowser, type BrowserMode } from "./components/project-browser";
import type { AccountAction, BoardItem, ChatGroupIntent, ProjectAction, ThreadAction } from "./components/sidebar";
import { UsagePanel } from "./components/usage";
import { AccountPanel, openAccountModal } from "./components/account";
import { Cover } from "./components/cover";
import { closingQuestion, endsOnQuestion } from "./components/reply-question";
import {
  currentSession,
  logOut,
  onAuthChange,
  onUsageReportDeviceRefused,
  thisDeviceAuthorized,
  pullAccess,
  pullAccount,
  pullAccountUsage,
  pullUsageHistory,
  pullMinAppVersion,
  pullProviderKey,
  pullBackupAccount,
  reportAsk,
  reportRejectedKey,
  renewRefusedSession,
  pullAliasRoutes,
  pullFreeFallbackKey,
  pullFreeHaiku,
  freeHourRunning,
  startFreeHour,
  pullFreeKey,
  pullUsageTotal,
  pullResetCards,
  useResetCard,
  pullAliasLabels,
  pullAliasPace,
  pullHouseSettings,
  pullProviderLogos,
  pullAliasUsage,
  pullHouseNames,
  pushUsage,
  resetUsagePush,
  setServerUsageHandler,
  stopWatchingAccess,
  stopWatchingAccount,
  stopWatchingModelVisibility,
  submitFeedback,
  pullFeedbackReplies,
  pullFeedbackThread,
  markFeedbackRepliesRead,
  replyToTeam,
  watchAccess,
  watchAccount,
  watchAppAnnouncement,
  watchModelVisibility,
  pullAppAnnouncement,
  type AccountRow,
  type FreeHaiku,
  type ServerUsage,
  type Session
} from "./cloud";
import { AnnouncementBar } from "./components/announcement-bar";
import { openFeedback } from "./components/feedback";
import {
  checkFeedbackReplies,
  clearFeedbackReplies,
  feedbackRepliesSeen,
  installFeedbackReplies
} from "./components/feedback-replies";
import { ModelPicker } from "./components/model-picker";
import { openConnectScreen } from "./components/connect";
import { CUSTOM_ADD_ID, connectProvider, orderedConnectProviders, setCustomConnectProviders } from "./components/connect-registry";
import { ModePicker, MODES, APPROVALS, isAgentMode, normalApproval } from "./components/mode-picker";
import {
  PreviewPanel,
  type SideRunRequest
} from "./components/preview-panel";
import {
  CHAT_MODELS,
  contextWindowTokens,
  AGENT_WINDOWS,
  codeModelOptions,
  capEffortFor,
  connectedModelOptions,
  DEFAULT_EFFORT,
  findModelOption,
  effortLevelsFor,
  isFreeModel,
  FUSION_MODEL,
  HOUSE_PROVIDER,
  isFastAlias,
  isHouseAlias,
  isOwnKeyProvider,
  setConnectedProviders,
  type ConnectedProvider,
  houseModelPick,
  PLAN_ONLY,
  planLock,
  setTopTierPlan,
  normalizeEffort,
  oneRowPerModel,
  PROVIDERS,
  setAliasMultiples,
  setUsageRates,
  HOUSE_ALIAS_MODELS,
  setAliasRenames,
  setServerHouseNames,
  setServerHouseSettings,
  wireEffort,
  priceRows,
  priceFree,
  type ModelSelection
} from "./components/models";
import { setServerProviderLogos } from "./components/provider-logos";
import { icon } from "./components/icons";
import { showRichMenu } from "./components/rich-menu";
import { createDictation } from "./components/dictation";
import { getDictationSettings, hotkeyModeCode, onDictationSettingsChange } from "./components/dictation-settings";
import { showToast } from "./components/toast";
import { PhoneAccessModal } from "./components/remote-panel";
import {
  downloadRemoteFile,
  onRemoteCommand,
  remoteAnnounceCatalog,
  remoteBindCommand,
  remoteClearAsk,
  remoteEnabled,
  remoteFinishCommands,
  remoteNoteAsk,
  remoteNoteChoices,
  remoteNoteConfirm,
  remoteNoteSummary,
  remotePublishThread,
  remotePublishThreadLazy,
  remoteStart,
  remoteStop,
  remoteSyncThreadList,
  type RemoteCommand,
  remoteConfirmMatches,
  type RemoteCommandResult
} from "./remote";
import { screenShareAction, screenShareNoteStep, setPhonePanelSource, stopScreenShare } from "./screen-share";
import {
  phonePreviewAction,
  phonePreviewFeatures,
  phonePreviewNoteAsk,
  phonePreviewRunEnded,
  phonePreviewSignal,
  onPhonePreviewShowChat,
  onPhonePreviewSetting,
  setPhonePreviewPanel
} from "./phone-preview";
import { onPhoneBridgeSetting, phoneBridgeAllowed } from "./phone-bridge";
import { handleControlStart, phoneControlDevice, phoneControlReady, watchPhoneControl } from "./phone-control";
import {
  chromePageLine,
  chromePanelPublish,
  chromePanelSend,
  chromePanelSendThread,
  chromePanelShow,
  chromePanelShows,
  onChromePanel
} from "./chrome-panel";
import { startChromeRelay } from "./chrome-relay";
import { formatSize, stepLabel, withoutAppNotes } from "./components/chat";
import { setSpeedMeterVisible, type TokenMeterState } from "./components/token-meter";
import { CustomizePanel } from "./components/customize";
import {
  SettingsPanel,
  bridgeSuggestionsOn,
  notifySoundOn,
  questionNotificationsOn,
  runNotificationsOn,
  type ThemeName
} from "./components/settings-panel";
import { buildCodeHandoff, exportFileName, threadMarkdown, threadPrintHtml } from "./components/chat-export";
import { applyEffects } from "./components/effects";
import { installPathLinks } from "./components/path-links";
import { installCodeCopy } from "./components/copy-code";
import { installZoom } from "./components/zoom";
import { installEscToStop } from "./components/esc-stop";
import { showSplitNudge, hideSplitNudge } from "./components/split-nudge";

// The client's Animations / Tool icons choices, before the first chat paints.
applyEffects();
// File paths in replies open in File Explorer (click) or offer a menu (right-click).
installPathLinks();
// Code blocks in replies (paths, commands, SQL) get a one-press copy button.
installCodeCopy();
import type { ModsData } from "./ipc";
import { ExpoPanel } from "./components/expo-panel";
import { checkForUpdatesNow, requestUpdatePrompt, startUpdateWatch, type InPlaceState } from "./updater";
import { isOlderThan, showUpdateRequired } from "./components/update-required";
import "./theme/globals.css";
import "./theme/tokens.css";
import "./app.css";
// The cover's type: Caslon (Libre Caslon Text, SIL Open Font License), bundled
// so it works offline.
import "@fontsource-variable/source-serif-4/index.css";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "@fontsource-variable/unbounded/index.css";
import "@fontsource/libre-caslon-text/400.css";
import "@fontsource/libre-caslon-text/400-italic.css";
import "@fontsource/libre-caslon-text/700.css";

/** The startup guard in index.html: the step reached, and whether all of it ran. */
const bootGuard = window as unknown as { __hormaStage?: string; __hormaReady?: boolean };

const bootMark = (label: string) => {
  if (!label.startsWith("hb ")) bootGuard.__hormaStage = label;
  void api.debugLog(`${label} @${Math.round(performance.now())}ms`);
};
bootMark("js: module start");

// A fresh document cannot own a native pane view opened by an earlier one:
// the view lives on the window, not in this page, so without this it would
// keep floating over the app with no tab bar left to close it. A new document
// has no remote tabs yet, so anything still open belongs to the old one.
void api.paneBrowserClose().catch(() => {});

// A heartbeat while the app boots. If these stop, the JS thread itself is
// blocked; if they keep arriving late on the Rust side, the window's main
// thread is the one that is busy.
let beats = 0;
const beatTimer = window.setInterval(() => {
  beats += 1;
  bootMark(`hb ${beats}`);
  if (beats >= 40) window.clearInterval(beatTimer);
}, 250);

/**
 * The inspector panel - Files, Changes, Console, Preview and Pi - is hidden from
 * the UI for now. Nothing is deleted: the panel, its tabs, its launchers and all
 * of their handlers stay in place, so setting this to true brings the whole
 * thing back exactly as it was.
 */
const SHOW_INSPECTOR: boolean = false;

/**
 * The header's brand mark and project label. Hidden for now; both elements are
 * still built and kept in sync, so flipping this to true restores the row.
 */
const SHOW_HEADER_TITLE: boolean = false;

interface StoredThread {
  id: string;
  title: string;
  updatedMs: number;
  /** Model this chat last ran with; restored when the thread is reopened. */
  provider?: string;
  model?: string;
  /** Auto-compact state: the summary that replaces the oldest messages. */
  compact?: { dropCount: number; summary: string; atMs: number };
  /** The persistent objective this chat carries between turns, if any. */
  goal?: GoalView;
  /** The composer's token usage and context meters. */
  tokens?: TokenMeterState;
  /** A Chat-side chat that has read a file on this PC: its link guard holds for good. */
  readLocal?: boolean;
  /** Chat side: the side-by-side Document Editor state saved with this chat. */
  doc?: DocState;
  /** Bridge side: the folder the agent works in, which agent, and its own session id. */
  bridgeFolder?: string | null;
  bridgeAgent?: string;
  bridgeSession?: string | null;
  /** Bridge side: the agent that last ran a turn here (another one gets a hand-off). */
  bridgeSessionAgent?: string;
  /** Bridge side: the chat's separate copy of its folder, where its agent works (bridge/copies.rs). */
  bridgeCopy?: string;
  /** Bridge side: the copy was kept/discarded so the next turn hands off in the real folder. */
  bridgeMoved?: boolean;
  /** Bridge side: the model, reasoning level and speed the chat runs with. */
  bridgeSelection?: BridgeSelection;
  messages: Array<{
    role: string;
    text: string;
    /** Reply clock: drives the "Thought for Xs" row after a restart. */
    startedMs?: number;
    endedMs?: number;
    /** When the user sent it: the date and time in its hover line. */
    sentMs?: number;
    /** The report length a Chat-side Research message asked for. */
    research?: ResearchLength;
    /** Citation style a Chat-side Research message picked. */
    citationStyle?: CitationStyle;
    attachments?: AttachmentInfo[] | null;
    /** A persisted compaction marker: the boundary card in the transcript. */
    compaction?: { summary: string; tokensIn: number; tokensOut: number };
    segments?: any[];
  }>;
}

/**
 * One chat. Every controller owns its own DOM, transcript, pending queue, and
 * run state, so switching chats never disturbs a run that is in flight: the
 * active one is attached to the page while the rest wait, detached, in this map.
 */
interface ChatController {
  id: string;
  title: string;
  updatedMs: number;
  provider: string;
  model: string;
  /** The project this chat belongs to; null means the no-project scope. */
  scope: string | null;
  /** Which side's list the chat lives in. A Chat-side chat has no project
   *  (scope null), runs the Chat profile and is never published. */
  side: Side;
  /** Chat side: a file on this PC was read (attached, or by a tool). Saved with
   *  the chat and never cleared, so the link guard holds for the whole chat. */
  readLocal: boolean;
  /** Chat side: temporary private chat (never saved to disk, memory, or phone). */
  ephemeral?: boolean;
  /** Chat side: the side-by-side Document Editor state for this chat. */
  doc?: DocState;
  /** Bridge side: the agent this chat runs, and that agent's own session id,
   *  passed back each turn so it continues the same conversation. */
  bridgeAgent?: string;
  bridgeSession?: string | null;
  /** Bridge side: the agent that last ran a turn here; a switch hands the chat over. */
  bridgeSessionAgent?: string;
  /** Bridge side: the chat's separate copy of its folder (its agent works there), and
   *  files changed in it; `bridgeCopyWanted` makes one with the first message. */
  bridgeCopy?: string;
  bridgeCopyChanged?: number;
  bridgeCopyWanted?: boolean;
  /** The copy was kept or discarded: the next turn starts in the real folder, handed the chat so far. */
  bridgeMoved?: boolean;
  bridgeCopyBusy?: boolean;
  bridgeRunActive?: boolean;
  bridgeSendCancelled?: boolean;
  bridgeTurnErrored?: boolean;
  copyChip?: HTMLButtonElement;
  /** Bridge side: the model, reasoning level and speed; changes reach the agent live. */
  bridgeSelection?: BridgeSelection;
  /** Chat side: an in-flight AI edit initiated from the Document Editor. */
  pendingDocEdit?: PendingDocEdit;
  chat: Chat;
  running: boolean;
  /** A card is waiting on the person before this send starts; the run guard leaves the chat be (run-guard.ts). */
  asking?: boolean;
  /** Pre-flight work (key fetch, effort save) is in progress before `runAgent` registers the run. */
  starting?: boolean;
  /** Monotonic counter per send so recalled/stopped pre-flight work cannot launch stale runs. */
  sendSeq?: number;
  queue: QueuedMessage[];
  /** Coalesces mid-run saves for this chat alone. */
  persistTimer: number | undefined;
  /** Whether this chat exists on disk yet; a fresh draft is saved on send. */
  persisted: boolean;
  /** The last limit notice this chat showed, so repeats stay quiet. */
  lastLimitKey?: string;
  /** Whether the sign-in card is already in this chat's transcript. */
  authNotice?: boolean;
  /** Whether the end-of-trial card is already in this chat's transcript. */
  trialNotice?: boolean;
  /** Auto-compact state, mirrored to the stored thread. */
  compact?: { dropCount: number; summary: string; atMs: number };
  /** The latest provider-reported context reading for this chat. */
  contextUsage?: { tokens: number; model: string };
  /** Drop count in force when the in-flight run was dispatched. */
  compactBase?: number;
  /** History size a run was asked to compact at; cleared when it did. */
  compactAsked?: number;
  /** /compact: the next send folds the older chat into a summary whatever its size. */
  compactNext?: boolean;
  /** History size at the last compaction that did not happen. */
  compactMissedAt?: number;
  /** The persistent objective this chat works toward across turns. */
  goal?: GoalView;
  /** Ultra's standing invitation: the next message becomes the objective. */
  goalArmed: boolean;
  /** Automatic turns spent since a person last touched the goal. */
  goalContinues: number;
  /** The goal the run in flight was sent under: a goal set mid-run is not its to close. */
  runGoal?: GoalView;
  /** Whether the run in flight came from a phone, so a goal's next turn keeps the gate. */
  runRemote?: boolean;
  /** This chat's own mode, once it was tiled in a split or picked one; unset follows the default. */
  mode?: AgentMode;
  /** The last messages the person sent, newest last: what a suggestion builds on. */
  recentAsks?: string[];
  /** The composer mode the newest message was sent in. */
  suggestMode?: string;
  /** Bumped by every send and every suggestion request, so a stale guess never shows. */
  suggestSeq?: number;
}

let project: string | null = null;
/** The account's wide window: a rolling week, or a month while the dashboard
 *  has its weekly cap off. */
let accountWindow: "day" | "week" | "month" = "week";
/** The dashboard switches as last seen, "weekly|5h"; null until the first row. */
let lastLimitSwitches: string | null = null;
/** The projects list the sidebar shows: pinned, then recent. */
let projects: ProjectInfo[] = [];
let settings: Settings | null = null;
let threads: ThreadMeta[] = [];
const controllers = new Map<string, ChatController>();
/** The chat on screen. Background chats keep working while detached. */
let active: ChatController | null = null;
/** The owner's Balance / boosts switches, read on launch and on each sign-in or sign-out. */
let walletFeatures: WalletFeatures = { balance: false, boosts: false };

/** localStorage, or null where reading it throws. */
function localStore(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
/** The side on screen: Chat or Code (the default), remembered between launches. */
let side: Side = loadSide(localStore());
/** The Chat side's own chats, newest first; `threads` stays the Code side's. */
let chatThreads: ThreadMeta[] = [];
/** The Bridge side's own chat list (whatever folder each chat works in). */
let bridgeThreads: ThreadMeta[] = [];
/** One side's chat list. */
function listFor(which: Side): ThreadMeta[] {
  return which === "chat" ? chatThreads : which === "bridge" ? bridgeThreads : threads;
}
/** The list the sidebar shows: a new Bridge chat not saved yet still shows under its folder. */
function sidebarList(): ThreadMeta[] {
  const list = listFor(side);
  if (side !== "bridge" || active?.side !== "bridge" || !active.scope || list.some((thread) => thread.id === active!.id)) return list;
  return [{ id: active.id, title: active.title || "New chat", updatedMs: Date.now(), folder: active.scope }, ...list];
}
/** The Chat side's groups: folders in its chat list. */
let chatGroups: ChatGroup[] = [];
/** New chats started inside a group, by chat id, until the list carries them. */
const newChatGroups = new Map<string, string>();

/** The group a Chat chat sits in, while that group is saved. */
function chatGroupFor(id: string): string | undefined {
  const group = chatThreads.find((thread) => thread.id === id)?.group ?? newChatGroups.get(id);
  return chatGroups.some((entry) => entry.id === group) ? group : undefined;
}
/** Each side's last open chat, so switching back opens it again. */
const lastOpen: Record<Side, string | null> = { chat: null, code: null, bridge: null };
/** The coding agents found on this PC, for the Bridge side's pill. */
let bridgeAgents: BridgeAgent[] = [];
/** Each agent's models (its own list, asked once per run), and the ones being asked. */
const bridgeModels = new Map<string, BridgeModel[]>();
const bridgeModelsLoading = new Set<string>();
/** "Compare": the agent the next Bridge message also goes to, in a chat beside it. */
let compareAgent: string | null = null;
const bridgePicker = new BridgePicker({
  pickAgent: (id) => {
    saveBridgeAgent(localStore(), id);
    if (active?.side === "bridge") {
      active.bridgeAgent = id;
      active.bridgeSelection = loadBridgeSelectionFor(localStore(), id);
      if (active.persisted || hasConversation(active.chat.snapshotForStorage())) void persistThread(active);
    }
    paintBridgePicker();
    void loadBridgeModels(id);
  },
  refresh: () => void refreshBridgeAgents(true),
  manage: () => settingsPanel.open("providers"),
  compare: (id) => {
    compareAgent = id;
    paintBridgePicker();
  },
  select: (selection) => {
    const agentId = bridgeAgentOf(active)?.id ?? loadBridgeAgent(localStore());
    if (agentId) saveBridgeSelectionFor(localStore(), agentId, selection);
    else saveBridgeSelection(localStore(), selection);
    if (active?.side === "bridge") {
      active.bridgeSelection = selection;
      if (active.persisted || hasConversation(active.chat.snapshotForStorage())) void persistThread(active);
    }
    paintBridgePicker();
  }
});
/** The agent a Bridge chat runs: its own pick while installed, else the last one picked. */
function bridgeAgentOf(controller: ChatController | null | undefined): BridgeAgent | null {
  const saved = controller?.side === "bridge" ? controller.bridgeAgent ?? loadBridgeAgent(localStore()) : loadBridgeAgent(localStore());
  return pickAgent(bridgeAgents, saved);
}
const BRIDGE_NO_COMPARE = new Set(["antigravity", "gemini"]);

/** Repaint the Bridge pill for the open chat. */
function paintBridgePicker(): void {
  const agent = bridgeAgentOf(active);
  const models = agent ? bridgeModels.get(agent.id) ?? [] : [];
  if (compareAgent && bridgeAgents.length) {
    const agentDriver = agent?.driver ?? agent?.id ?? "";
    const twin = bridgeAgents.find((item) => item.id === compareAgent);
    const twinDriver = twin?.driver ?? twin?.id ?? "";
    if (
      !twin ||
      !agent ||
      twin.id === agent.id ||
      twinDriver === agentDriver ||
      BRIDGE_NO_COMPARE.has(agentDriver) ||
      BRIDGE_NO_COMPARE.has(twinDriver)
    ) {
      compareAgent = null;
    }
  }
  const selection =
    active?.side === "bridge" && active.bridgeSelection
      ? active.bridgeSelection
      : agent
        ? loadBridgeSelectionFor(localStore(), agent.id)
        : loadBridgeSelection(localStore());
  bridgePicker.set({
    agents: bridgeAgents,
    agent: agent?.id ?? null,
    models,
    loading: agent ? bridgeModelsLoading.has(agent.id) : false,
    selection: fitSelection(models, selection),
    compare: compareAgent
  });
  syncSplitPickerFaces();
}
/** Ask an agent for its models (free: the agent's own start-up answer). */
async function loadBridgeModels(agent: string, refresh = false): Promise<void> {
  if (bridgeModelsLoading.has(agent) || (!refresh && bridgeModels.has(agent))) return;
  bridgeModelsLoading.add(agent);
  paintBridgePicker();
  try {
    bridgeModels.set(agent, await api.bridgeModels(agent, refresh));
  } catch {
    if (!bridgeModels.has(agent)) bridgeModels.set(agent, []);
  } finally {
    bridgeModelsLoading.delete(agent);
    paintBridgePicker();
  }
}
/** Look for the installed agents again and repaint the pill. */
async function refreshBridgeAgents(refresh = false): Promise<void> {
  bridgeAgents = await api.bridgeAgents().catch(() => []);
  if (compareAgent && !bridgeAgents.some((item) => item.id === compareAgent)) compareAgent = null;
  paintBridgePicker();
  if (phoneBridgeAllowed()) announcePhoneCatalog();
  // The footer counts the agents that are on and signed in (the check is cached per run).
  void api
    .bridgeProviders(false, false)
    .then((list) =>
      sidebar.setBridgeAgents(
        list
          .filter((s) => s.instance.enabled && s.installed && s.auth.status === "authenticated")
          .map((s) => ({ driver: s.instance.driver, name: s.instance.displayName || s.name }))
      )
    )
    .catch(() => {});
  const agent = bridgeAgentOf(active);
  if (agent) void loadBridgeModels(agent.id, refresh);
}
// A Bridge agent's model window, so the context meter can size it.
void listen<{ model: string; window: number }>("bridge-window", (event) => {
  if (event.payload?.model && event.payload.window > 0) AGENT_WINDOWS.set(event.payload.model, event.payload.window);
});
/** The Chat side's two names; a new Chat chat starts on the last one picked. */
const CHAT_MODEL_KEY = "hm.chatModel";
let chatModelPick = ((): string => {
  try {
    const saved = localStore()?.getItem(CHAT_MODEL_KEY) ?? "";
    return CHAT_MODELS.includes(saved) ? saved : CHAT_MODELS[0];
  } catch {
    return CHAT_MODELS[0];
  }
})();
/** An empty Chat-side chat's one line (the spec's words). */
const CHAT_EMPTY_LINE = "Ask anything. I can search the web and read files on this PC.";
/** Why a Chat name is locked on an account with no paid plan (a trial is not one). */
const CHAT_PLAN_LOCK = "Paid plans only";
/** An empty Chat-side chat on such an account says so, above the upgrade button. */
const CHAT_PLAN_LINE = "Chat needs a paid plan.";

/** Which side a chat id belongs to: its open controller's, else the side on screen (where the sidebar shows it). */
function threadSide(id: string): Side {
  return controllers.get(id)?.side ?? side;
}

/** The thread calls' last argument: "chat" or "bridge" names that side's list; the Code side leaves it out. */
function sideArg(which: Side): "chat" | "bridge" | undefined {
  return which === "code" ? undefined : which;
}

const root = document.getElementById("app")!;
const appShell = document.createElement("div");
appShell.className = "app-shell";
// The inspector stays mounted and wired; this only takes it out of the layout.
appShell.classList.toggle("no-inspector", !SHOW_INSPECTOR);
root.appendChild(appShell);

// The chats each build their own view; only the active one is attached below.
const piPanel = new PiPanel();
const workspace = new Workspace(piPanel);
const previewPanel = new PreviewPanel();
const settingsModal = new SettingsModal(
  () => {},
  () => refreshAfterSettings()
);
// The Settings and project-browser modals live outside the app shell so their
// fixed overlay is not clipped by the layout; they must be mounted explicitly.
document.body.appendChild(settingsModal.node);
// Phone access shares the overlay style; mounted the same way so its fixed
// layer is never clipped by the app shell.
const phonePanel = new PhoneAccessModal({
  onEnabledChange: (on) => {
    syncPhoneToggle();
    if (on) seedPhoneView();
  },
  // Closing the window only hides it while this is on, so the card says so.
  keepRunningInTray: () => settings?.keepRunningInTray ?? true
});
document.body.appendChild(phonePanel.node);
const projectBrowser = new ProjectBrowser(
  (path) => void openProject(path),
  (parent, name) => void createProject(parent, name)
);
document.body.appendChild(projectBrowser.node);
let sidebar: Sidebar;
let modelPicker: ModelPicker;
let modePicker: ModePicker;
/** The Chat side's model menu, in the composer where the Code side keeps both pickers. */
let chatModelMenu: ChatModelMenu;
/** The Chat side's effort, picked in its model menu; the Code side keeps settings.reasoningEffort. */
let chatEffort = loadChatEffort(localStore());
/** Each model's own effort (side.ts effortKey); a model with none starts at its side's stored level. */
const modelEfforts = loadModelEfforts(localStore());

/**
 * Where a Code-side model with no pick of its own starts. The stored level
 * itself follows each run (storeRunEffort), so it is kept apart here.
 */
const CODE_DEFAULT_EFFORT_KEY = "code:default";

/** A Code-side model's effort: its own last pick, or the Code side's starting level, held to what the name sells. */
function codeEffortFor(provider: string, model: string): string {
  return capEffortFor(
    model,
    modelEfforts[effortKey("code", provider, model)] ??
      modelEfforts[CODE_DEFAULT_EFFORT_KEY] ??
      settings?.reasoningEffort ??
      DEFAULT_EFFORT
  );
}

/**
 * The engine reads the stored level when a run starts, so a Code chat stores
 * its own model's level just before it runs. The starting level for models
 * with no pick is written down first, so this never moves them.
 */
async function storeRunEffort(controller: ChatController) {
  const current = settings;
  if (!current) return;
  const level = codeEffortFor(controller.provider, controller.model);
  const stored = current.reasoningEffort ?? DEFAULT_EFFORT;
  if (stored === level) return;
  if (!(CODE_DEFAULT_EFFORT_KEY in modelEfforts)) rememberModelEffort(CODE_DEFAULT_EFFORT_KEY, stored);
  try {
    settings = await api.saveSettings({
      provider: current.provider,
      model: current.model,
      baseUrl: current.baseUrl,
      maxIterations: current.maxIterations,
      reasoningEffort: level
    });
  } catch {
    workspace.appendConsole("stderr", "Could not save the reasoning effort for this run.");
  }
}

/** A Chat-side model's effort: its own last pick, or the Chat side's level. */
function chatEffortFor(model: string): string {
  return capEffortFor(model, modelEfforts[effortKey("chat", HOUSE_PROVIDER, model)] ?? chatEffort);
}

function rememberModelEffort(key: string, level: string) {
  modelEfforts[key] = level;
  saveModelEfforts(localStore(), modelEfforts);
}
// Token counts under each bar, and what each model consumed this week.
const usagePanel = new UsagePanel({ showTokens: true, showModels: true });
const accountPanel = new AccountPanel({
  onLogin: () =>
    openAccountModal({
      onSignedIn: () => void afterSignIn(),
      openExternal: (url) => void api.openExternal(url).catch(() => {})
    }),
  onLogout: () => logOut()
});

let coverInTray = false;
/** "Not now" holds until the next sign-in, so a token refresh never reopens it. */
let coverDismissed = false;
let coverAuthSeen = false;
const openSignIn = (register: boolean) =>
  openAccountModal({
    onSignedIn: () => void afterSignIn(),
    openExternal: (url) => void api.openExternal(url).catch(() => {}),
    register
  });
const cover = new Cover({
  onLogin: () => openSignIn(false),
  onRegister: () => openSignIn(true),
  onDismiss: () => {
    coverDismissed = true;
  }
  // The leaves' breeze plays even where Windows' Animation effects are off
  // (decided 2026-10-18).
}, "always");
cover.show("splash");
void api.startedInTray().then((inTray) => {
  coverInTray = inTray;
  if (inTray) cover.remove();
});

/** Whether the app is logged in, and the plan the account actually holds. */
let signedIn = false;
// The session the auth listener last reported, so a send reads the account's
// token straight from here instead of taking the client's lock - which can
// mean a token refresh over the network - on every run.
let authSession: Session | null = null;
/** False until the stored session has been checked, so a fresh chat can wait. */
let authResolved = false;
let accountPlanLabel: string | null = null;
/** The account row as this app last saw it, for admin edits that land live. */
let accountPlan = "";

let lastResetAt: string | null = null;
let lastUsageSetAt: string | null = null;

/** When the free month ends, as the account row last reported it. */
let trialEndsAt: string | null = null;
/**
 * True once the account row has actually been read this session. A plan-less
 * account is only gated after that: a slow or offline start must never lock a
 * paying client out on a guess.
 */
let accountKnown = false;

/** The day a free month ends, short enough for the sidebar and the wall. */
function trialEndLabel(): string | null {
  if (!trialEndsAt) return null;
  const date = new Date(trialEndsAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** A trial whose month is up: the app stops and asks for a plan. */
/**
 * Signed in, the account read, and no plan at all - never a trial, or a plan
 * an admin took away. Without this the account ran on the base allowance for
 * free: the server sizes a plan-less account like Plus, and only an ended
 * trial ever put the wall up.
 */
function planMissing(): boolean {
  return signedIn && accountKnown && !accountPlan && !trialEndsAt;
}

/** Whether sending is closed until a plan is in force. */
function planGateOn(): boolean {
  return trialExpired() || planMissing();
}

function trialExpired(): boolean {
  if (!trialEndsAt) return false;
  // A paid plan outranks a leftover trial date: an order approval once wrote
  // the plan without taking the end date along, and a client who has paid
  // must never meet the wall.
  if (accountPlan && accountPlan !== "trial") return false;
  const at = Date.parse(trialEndsAt);
  return Number.isFinite(at) && at <= Date.now();
}

function applyPlanStatus() {
  const ends = trialEndLabel();
  const onTrial = signedIn && accountPlan === "trial" && !!ends;
  usagePanel.setPlanStatus(
    !signedIn
      ? "Not signed in"
      : trialExpired()
        ? "Free trial ended"
        : onTrial
          ? `Free trial - ends ${ends}`
          : accountPlanLabel
            ? accountPlanLabel
            : accountKnown
              ? "No plan yet"
              : "Loading your plan..."
  );
  accountPanel.setPlanStatus(
    !signedIn
      ? ""
      : trialExpired()
        ? "Free trial ended - choose a plan"
        : onTrial
          ? `Free trial - ends ${ends}`
          : accountPlanLabel
            ? `${accountPlanLabel} plan - synced`
            : accountKnown
              ? "No plan yet"
              : "Loading your plan..."
  );
}

/**
 * Point the local usage ledger at this account and render its own windows.
 * Awaited before the plan is adopted, because adopting a plan pushes usage up
 * and it must push this account's numbers, never the previous login's.
 */
async function adoptAccountUsage(userId: string) {
  // A summary queued for the previous login must not reach this account's row.
  resetUsagePush();
  await api.usageSetAccount(userId).catch(() => {});
  // "Syncing" until the account answers, never this PC's local tally.
  usagePanel.waitForAccount(true, false);
  await usagePanel.refresh(true);
}

/**
 * Point the ledger back at the signed-out file. Applied before the sign-out
 * round trip, so the sidebar clears at once and a failed sign-out still
 * cannot leave another account's usage on screen.
 */
function detachAccountUsage() {
  resetUsagePush();
  // No account to wait for: the local read is the right one.
  usagePanel.waitForAccount(false);
  // No account, no account window: the panel falls back to this PC's tally.
  void api.usageClearServer().catch(() => {});
  accountWindow = "week";
  usagePanel.setWindow("week");
  lastLimitSwitches = null;
  void api
    .usageSetAccount(null)
    .then(() => usagePanel.refresh(true))
    .catch(() => {});
}

/**
 * Adopt the account's plan and access, then refresh so the first snapshot
 * syncs. The plan is billing's to set - nothing counts as paid until it says
 * so - and the admin dashboard owns which models are on offer.
 */
async function afterSignIn() {
  try {
    const [account, access] = await Promise.all([pullAccount(), pullAccess()]);
    accountKnown = true;
    const plan = account?.plan ?? "";
    const label = account?.plan_label ?? "";
    accountPlan = plan;
    adoptPlanLocks();
    accountPlanLabel = plan ? label || plan : null;
    trialEndsAt = account?.trial_ends_at ?? null;
    if (!planGateOn()) clearTrialWall();
    void showTrialWall();
    // Local usage accounting follows the account tier, or the default tier
    // while the account has no plan.
    settings = await api.setPlan(plan || "plus");
    applyAccess(access?.providers ?? null, access?.models ?? null);
    lastAccessFetchMs = Date.now();
    // An admin reset reaches this machine as a marker; drop the entries it
    // covers so the local windows match the account again.
    lastResetAt = account?.admin_reset_at ?? null;
    if (account?.admin_reset_at) {
      const cutoff = Date.parse(account.admin_reset_at);
      if (Number.isFinite(cutoff)) await api.keepUsageAfter(cutoff, account.admin_reset_at);
    }
    // A usage level set from the dashboard rebuilds the local windows so they
    // read the same numbers; the app only applies each set once.
    lastUsageSetAt = account?.usage_set_at ?? null;
    if (account?.usage_set_at) {
      await api.usageApplySet(account.usage_set_at, account.usage_set_pct ?? 0);
    }
    // The account's own window, before anything is spent: the app reads the
    // same numbers the account page shows from here on.
    await pullAccountUsage()
      .then((usage) => (usage ? adoptServerUsage(usage) : null))
      .catch(() => {});
    await refreshProviderKey();
  } catch {
    /* offline is fine; the next refresh pushes again */
  }
  applyPlanStatus();
  await usagePanel.refresh(true);
  offerPlanWelcome();
}

/**
 * Adopt an admin edit the moment it lands. A plan change swaps the local
 * usage tier; a newer reset marker drops the entries it covers, so a reset
 * sticks instead of syncing back on the next push.
 */
async function applyAccountRow(row: AccountRow) {
  accountKnown = true;
  // After a payment: the one-time "how your tokens refill" setup, on the website.
  usagePanel.setSetupPrompt(Boolean(row.usage_setup_pending), () =>
    void api.openExternal("https://hormachuelos.com/setup").catch(() => {})
  );
  // The weekly or 5-hour switch moved on the dashboard: the window itself
  // changed shape (a week, or a rolling month; a 5-hour cap or none), so the
  // account's numbers are read again now rather than at the next report.
  const switches = `${row.limit_weekly_on !== false}|${row.limit_5h_on === true}|${row.usage_window ?? ""}`;
  const hasSwitches = row.limit_weekly_on !== undefined || row.limit_5h_on !== undefined;
  if (hasSwitches && switches !== lastLimitSwitches) {
    const first = lastLimitSwitches === null;
    lastLimitSwitches = switches;
    if (!first) {
      void pullAccountUsage()
        .then((usage) => (usage ? adoptServerUsage(usage) : null))
        .catch(() => {});
    }
  }
  if (row.plan !== accountPlan || (row.trial_ends_at ?? null) !== trialEndsAt) {
    accountPlan = row.plan;
    adoptPlanLocks();
    accountPlanLabel = row.plan ? row.plan_label || row.plan : null;
    trialEndsAt = row.trial_ends_at ?? null;
    // A bought plan clears the end date, so the wall comes down by itself.
    if (!planGateOn()) clearTrialWall();
    settings = await api.setPlan(row.plan || "plus");
    applyPlanStatus();
    await usagePanel.refresh(true);
    void showTrialWall();
  }
  if (row.admin_reset_at !== lastResetAt) {
    lastResetAt = row.admin_reset_at;
    const cutoff = row.admin_reset_at ? Date.parse(row.admin_reset_at) : NaN;
    if (Number.isFinite(cutoff) && row.admin_reset_at) {
      await api.keepUsageAfter(cutoff, row.admin_reset_at);
      await usagePanel.refresh(true);
      showToast("Your usage was reset");
    }
  }
  if (row.usage_set_at !== lastUsageSetAt) {
    lastUsageSetAt = row.usage_set_at;
    if (row.usage_set_at) {
      await api.usageApplySet(row.usage_set_at, row.usage_set_pct ?? 0);
      await usagePanel.refresh(true);
      showToast(`Usage set to ${row.usage_set_pct ?? 0}%`);
    }
  }
}

let accountWatchTimer: number | undefined;
let keyWatchTimer: number | undefined;

/** Live account events while signed in, plus a slow poll as a safety net. */
function startAccountWatch() {
  stopAccountWatch();
  void refreshProviderKey();
  void watchAccount((row) => {
    void applyAccountRow(row).catch(() => {});
  }).catch(() => {});
  void watchAccess(() => {
    lastAccessFetchMs = 0;
    void refreshAccess(true);
  }).catch(() => {});
  void watchModelVisibility(() => {
    lastAccessFetchMs = 0;
    void refreshAccess(true);
  }).catch(() => {});
  accountWatchTimer = window.setInterval(() => {
    if (!signedIn) return;
    void pullAccount()
      .then((account) => {
        if (account) return applyAccountRow(account);
      })
      .catch(() => {});
    // The month can run out while the app sits open: the row does not change
    // on its own, so the clock is checked here too.
    void showTrialWall();
    // Realtime can drop on a flaky connection; the slow tick is its safety net.
    void refreshAccess();
    void refreshAnnouncement();
    // The free Haiku timer ticks only while it is on screen: Haiku picked, or
    // the menu open.
    if (modelPicker.followsFreeHaiku) void refreshFreeHaiku();
  }, 60_000);
  keyWatchTimer = window.setInterval(() => {
    if (!signedIn) return;
    void refreshProviderKey();
  }, 300_000);
}

function stopAccountWatch() {
  stopWatchingAccount();
  stopWatchingAccess();
  stopWatchingModelVisibility();
  if (accountWatchTimer !== undefined) {
    window.clearInterval(accountWatchTimer);
    accountWatchTimer = undefined;
  }
  if (keyWatchTimer !== undefined) {
    window.clearInterval(keyWatchTimer);
    keyWatchTimer = undefined;
  }
}

let lastAccessKey = "";
/** The grants in force, kept so the phone's menu mirrors what the desk shows. */
let accessProviders: string[] | null = null;
let accessModels: string[] | null = null;

/** Unlock the plan-gated names on Max 10x/20x and lock them elsewhere; the
 *  picker is rebuilt so its notes match the plan just read. */
function adoptPlanLocks() {
  setTopTierPlan(accountPlan);
  modelPicker.setAccess(accessProviders, shownModels(accessModels));
  syncChatLocks();
}

/**
 * Why a Chat-side name is locked on this account, or null. Both are paid-plan
 * names; `planLock` alone reads PLAN_ONLY, which does not list them, so a
 * trial or plan-less account is locked here once its plan has been read (never
 * on a guess while it loads).
 */
function chatLock(id: string): string | null {
  const unpaid = signedIn && accountKnown && (!accountPlan || accountPlan === "trial");
  return planLock(id) ?? (unpaid ? CHAT_PLAN_LOCK : null);
}

/** An empty Chat-side chat: its one line, or the lock and the upgrade button. */
function syncChatEmpty(controller: ChatController) {
  const lock = chatLock(controller.model);
  controller.chat.setWelcomeLine(
    lock ? CHAT_PLAN_LINE : CHAT_EMPTY_LINE,
    lock ? { label: "Upgrade plan", run: () => void api.openExternal(PLANS_URL) } : null,
    lock ? null : CHAT_IDEAS
  );
}

/** The plan changed: every Chat-side chat's empty line and the menu's locks follow. */
function syncChatLocks() {
  for (const controller of controllers.values()) if (controller.side === "chat") syncChatEmpty(controller);
  if (active?.side === "chat") chatModelMenu.set(active.model, chatLock);
}

/** The grants plus the plan-gated names, which every plan sees on the shelf. */
function shownModels(models: string[] | null): string[] | null {
  return models === null || models.length === 0 ? models : [...new Set([...models, ...Object.keys(PLAN_ONLY)])];
}

/** Adopt the admin's provider/model grants; identical lists change nothing. */
function applyAccess(providers: string[] | null, models: string[] | null) {
  const key = JSON.stringify([providers ?? [], models ?? []]);
  if (key !== lastAccessKey) {
    lastAccessKey = key;
    accessProviders = providers;
    accessModels = models;
    // The plan-gated names ride along, so a plan that cannot run one still
    // sees it marked, exactly as the site's list shows them.
    modelPicker.setAccess(providers, shownModels(models));
  }
  // A paired phone offers the same menu, so the PC's row carries it.
  announcePhoneCatalog();
}

/**
 * The desk's model menu exactly as the picker shows it: one row per model
 * name, never the provider behind it, plus the effort ladder. It rides to the
 * phone on this PC's own row (remote.ts), so the phone keeps no list of its
 * own and an admin grant takes effect on both screens at once.
 */
function phoneCatalog() {
  // A Chat-side chat on screen is never the phone's: it sees the Code default.
  const current: ModelSelection | null = active?.side === "code"
    ? { provider: active.provider, model: active.model }
    : settings
      ? { provider: settings.provider, model: settings.model }
      : null;
  const options = oneRowPerModel(codeModelOptions(accessProviders, accessModels), current);
  // Every model's own ladder, as the desk's picker shows it for that model:
  // the phone shows the one for the model it has picked. Ladders repeat, so
  // each is sent once and the models point at it by index.
  const ladders: Array<Array<{ id: string; label: string }>> = [];
  const ladderKeys: string[] = [];
  const ladderOf = (selection: ModelSelection) => {
    const levels = effortLevelsFor(selection).map((level) => ({ id: level.id, label: level.label }));
    const key = levels.map((level) => `${level.id}:${level.label}`).join("|");
    let index = ladderKeys.indexOf(key);
    if (index < 0) {
      index = ladders.push(levels) - 1;
      ladderKeys.push(key);
    }
    return { index, levels };
  };
  /** The level the desk keeps for a model, as a name on that model's ladder. */
  const deskLevel = (levels: Array<{ id: string }>, stored: string) =>
    levels.some((level) => level.id === stored) ? stored : wireEffort(stored);
  return {
    // The ladder belongs to the model the desk is on: six named tiers on
    // GPT-6 Astra, the provider's four everywhere else. Older phones read only this.
    efforts: effortLevelsFor(current).map((level) => ({ id: level.id, label: level.label })),
    ladders,
    // The Chat side's names, each with its ladder and the level the desk keeps.
    chat: CHAT_MODELS.map((model) => {
      const { index, levels } = ladderOf({ provider: HOUSE_PROVIDER, model });
      return { model, ladder: index, effort: deskLevel(levels, chatEffortFor(model)) };
    }),
    // The phone shows the same modes the composer here does, and the mode this
    // desk is on right now, so its chip starts out truthful.
    modes: MODES.map((mode) => ({ id: mode.id, label: mode.label, hint: mode.hint })),
    mode: settings?.agentMode ?? "none",
    models: options.map((item) => {
      const { index, levels } = ladderOf({ provider: item.provider, model: item.model });
      return {
        provider: item.provider,
        model: item.model,
        label: item.label,
        context: item.context,
        ladder: index,
        effort: deskLevel(levels, codeEffortFor(item.provider, item.model)),
        // The plan's usage claim travels with the name so the phone's picker
        // wears the same badge the desk's does, and the publishing company
        // travels too so it can wear the same maker's mark.
        ...(item.usage ? { usage: item.usage } : {}),
        ...(item.burn ? { burn: item.burn } : {}),
        ...(item.company ? { company: item.company } : {}),
        // The price card the menu here shows (input, output, cached; USD per
        // 1M, offers applied), dashboard cards included, so the phone states the same.
        ...phonePrice(item.provider, item.model)
      };
    }),
    current: {
      provider: current?.provider ?? "",
      model: current?.model ?? ""
    },
    // What this desk can do beyond the menu, so the phone offers only that.
    features: [
      ...phonePreviewFeatures(),
      "manage-folders",
      "bridge-folders",
      "screen-tiles",
      // Small live pictures of the main screen for the phone's Computers page.
      "screen-peek",
      ...(phoneBridgeAllowed() ? ["bridge-chat", "agent-limits"] : []),
      // The whole computer from the phone: its switch is on here and the hands are ready.
      ...(phoneControlReady() ? ["phone-control"] : [])
    ],
    // The coding agents on this PC, while Bridge messages from the phone are
    // on; `phone` is false for a third-party tool, which stays computer-only.
    bridgeAgents: phoneBridgeAllowed()
      ? bridgeAgents.map((agent) => ({ id: agent.id, name: agent.name, phone: bridgePhoneOk(agent.driver ?? agent.id) }))
      : [],
    // What the desk already read of those agents' limits: the phone never
    // makes it check, except a person's Refresh (runRemoteManage).
    bridgeLimits: phoneBridgeAllowed() ? phoneAgentLimits() : [],
    // The Code side's folders, empty ones too, and every name given a folder,
    // so the phone lists and names them as this desk does.
    projects: projects.filter((info) => info.exists).map((info) => ({ path: info.path, name: info.name })),
    folderNames: settings?.projectNames ?? {}
  };
}

/** A name's price card for the phone: `{ price: [input, output, cached] }`, or nothing. */
function phonePrice(provider: string, model: string): { price?: number[]; free?: boolean } {
  if (priceFree(model, provider)) return { free: true };
  const rows = priceRows(model, Date.now(), provider);
  return rows.length === 3 ? { price: rows.map((row) => row.after) } : {};
}

/** Each agent's last reading, kept across restarts so a sleeping PC still has something to show. */
const LAST_AGENT_LIMITS_KEY = "hm-agent-limits-last";

/** Every agent on this PC with what the Usage window last read of its limits (null: not read yet). */
function phoneAgentLimits() {
  const known = knownAgentLimits();
  let last: Record<string, UsageLimits> | null = null;
  try {
    last = JSON.parse(localStorage.getItem(LAST_AGENT_LIMITS_KEY) ?? "null");
  } catch {
    last = null;
  }
  const merged = withLastKnown(
    bridgeAgents.map((agent) => ({
      agent: agent.id,
      name: agent.name,
      driver: agent.driver ?? agent.id,
      limits: known.find((item) => item.agent === agent.id)?.limits ?? null
    })),
    last
  );
  const keep = Object.fromEntries(merged.flatMap((entry) => (entry.limits ? [[entry.agent, entry.limits]] : [])));
  localStorage.setItem(LAST_AGENT_LIMITS_KEY, JSON.stringify(keep));
  return phoneLimits(merged);
}

// A check or a live update moved an agent's limits: the phone's copy follows.
onAgentLimitsChange(() => {
  if (phoneBridgeAllowed()) announcePhoneCatalog();
});

/** When the phone's Refresh last made the agents check their limits. */
let phoneLimitsCheckedAt = 0;

/** Mirror the menu and the effort onto this PC's row for the phone's picker. */
function announcePhoneCatalog(effort?: string) {
  const catalog = phoneCatalog();
  // The stored level follows each run, so the open chat's own model says it.
  const chosen =
    effort ??
    (active && active.side !== "chat"
      ? codeEffortFor(active.provider, active.model)
      : settings
        ? codeEffortFor(settings.provider, settings.model)
        : DEFAULT_EFFORT);
  // A house tier the announced ladder does not carry (the desk sits on another
  // model) folds to the level it belongs to, so the phone's active chip always
  // reads as a name the ladder knows instead of a raw id.
  const known = catalog.efforts.some((level) => level.id === chosen);
  remoteAnnounceCatalog(catalog, known ? chosen : wireEffort(chosen));
}

/** The last access pull; a window focus asks again after this floor. */
let lastAccessFetchMs = 0;
const ACCESS_REFRESH_FLOOR_MS = 5_000;

async function refreshAccess(force = false) {
  if (!signedIn) return;
  const now = Date.now();
  if (now - lastAccessFetchMs < (force ? ACCESS_REFRESH_FLOOR_MS : 60_000)) return;
  lastAccessFetchMs = now;
  try {
    const access = await pullAccess();
    if (!access) return;
    applyAccess(access.providers, access.models);
    // A forced ask means something just changed (or the window came back), so
    // the free Haiku timer is read again with it.
    if (force) void refreshFreeHaiku();
  } catch {
    /* offline: the grants already in memory keep working */
  }
}

/** Today's free Haiku time; null while signed out or unread: no Free UI. */
let freeHaiku: FreeHaiku | null = null;
let freeHaikuRead: Promise<void> | null = null;

/**
 * Read the free Haiku day again and hand it to the picker. Cheap and read-only,
 * so it runs after every run, on menu open and on a slow tick; one read at a
 * time, since those can land together. Callers awaiting it share the active
 * request instead of returning before `freeHaiku` is populated.
 */
function refreshFreeHaiku(): Promise<void> {
  if (freeHaikuRead) return freeHaikuRead;
  freeHaikuRead = (async () => {
    try {
      const state = signedIn ? await pullFreeHaiku(await deviceFingerprint()).catch(() => null) : null;
      // A sign-out while the read was out wins: no timer for an account that left.
      freeHaiku = signedIn ? state : null;
      modelPicker.setFreeHaiku(freeHaiku);
      // The no-plan hint says whether Haiku still goes.
      if (planGateOn()) setTrialGates(true);
    } finally {
      freeHaikuRead = null;
    }
  })();
  return freeHaikuRead;
}

/**
 * Haiku 5.5 while its free time is on for this account. The server times the
 * free day itself and answers in its own words ("Free Haiku ..."), so the
 * app's no-plan wall steps aside instead of refusing a run the account has.
 */
function freeHaikuShown(model: string | undefined): boolean {
  return isFreeModel(model) && freeHaiku?.enabled === true;
}

/** Haiku with free time left today: it is spent before the plan's, so a spent
 *  plan window does not stop it. */
function freeHaikuLeft(model: string | undefined): boolean {
  return isFreeModel(model) && freeHaiku?.reason === null;
}

/** The free name is picked and the day has hours left, but none is running:
 *  a send waits for Start. Never on a server before free hours (sessionMs 0). */
function freeHourWaiting(model: string | undefined): boolean {
  return freeHaikuLeft(model) && (freeHaiku?.sessionMs ?? 0) > 0 && !freeHourRunning(freeHaiku);
}

/**
 * Start the account's next free hour (the model menu's button and the Start
 * card). True once an hour runs; otherwise a toast says why and the picker
 * shows the day as the server now has it.
 */
async function startFreeHourNow(): Promise<boolean> {
  try {
    const { state, refused } = await startFreeHour(await deviceFingerprint());
    freeHaiku = signedIn ? state : null;
    modelPicker.setFreeHaiku(freeHaiku);
    if (refused === null && freeHourRunning(state)) {
      showToast("Free hour started - it runs straight through");
      return true;
    }
    showToast(
      refused === "minutes"
        ? "Free time is used up for today"
        : refused === "network"
          ? "Too many free accounts have started on this network today - try again tomorrow"
          : "Free time is not available right now",
      true
    );
  } catch {
    showToast("Could not start the free hour - check your connection and try again", true);
  }
  return false;
}

/** The last time the account handed out keys; the refresh below throttles on it. */
let lastKeyFetchMs = 0;

let heldFreeKey: string | null = null;

/**
 * A reconnect storm asks for fresh keys on every attempt; this floor keeps
 * that cheap while still letting a filled account move within seconds.
 */
const KEY_REFRESH_FLOOR_MS = 5_000;

/** One sign-in renewal at a time, at most every 20 s, however many runs retry. */
let renewingToken: Promise<void> | null = null;
let lastTokenRenewMs = 0;

function renewRefusedToken(): Promise<void> {
  if (renewingToken || Date.now() - lastTokenRenewMs < 20_000) return renewingToken ?? Promise.resolve();
  lastTokenRenewMs = Date.now();
  renewingToken = renewRefusedSession()
    .then((token) => (token ? api.setRuntimeKey("hormachuelos", token) : undefined))
    .catch(() => {})
    .finally(() => {
      renewingToken = null;
    });
  return renewingToken;
}

async function refreshProviderKey(force = false) {
  if (!signedIn) return;
  const now = Date.now();
  if (now - lastKeyFetchMs < (force ? KEY_REFRESH_FLOOR_MS : 60_000)) return;
  lastKeyFetchMs = now;
  await Promise.all(
    PROVIDERS.map(async (provider) => {
      try {
        const key = await pullProviderKey(provider.id);
        if (key) await api.setRuntimeKey(provider.id, key);
      } catch {
        /* offline, or mid token refresh: what is in memory keeps working */
      }
    })
  );
  try {
    const backup = await pullBackupAccount();
    await api.setBackupRoute(
      backup?.provider ?? null,
      backup?.model ?? null,
      backup?.secret ?? null,
      backup?.primaryFull ?? false
    );
  } catch {
  }
  try {
    await api.setAliasRoutes(await pullAliasRoutes());
  } catch {
    /* offline, or an older database: the routes already held keep working */
  }
  try {
    const free = await pullFreeKey(force ? heldFreeKey : null);
    if (free) {
      heldFreeKey = free;
      await api.setRuntimeKey("fusion", free);
    }
  } catch {
    /* offline, or an older database: the key already held keeps working */
  }
  try {
    const fallback = await pullFreeFallbackKey();
    if (fallback) await api.setRuntimeKey("openrouter", fallback);
  } catch {
    /* offline, or an older database: that link simply has no key */
  }
  try {
    setServerHouseNames(await pullHouseNames());
    if (active) modelPicker.setSelection({ provider: active.provider, model: active.model });
  } catch {
    /* offline, or an older database: the compiled shelf keeps working */
  }
  try {
    const renames = await pullAliasLabels();
    setAliasRenames(renames);
    await api.setAliasLabels(renames);
    // The pill and the open menu paint the catalog's words, so they repaint
    // from it now that the names changed.
    if (active) modelPicker.setSelection({ provider: active.provider, model: active.model });
    // The menu the phone mirrors is built from the catalog, so a rename only
    // reaches the phone when the desk re-announces it.
    announcePhoneCatalog();
  } catch {
    /* offline, or an older database: the names already held keep working */
  }
  // Each house name's usage multiple, as the dashboard set it: the meter
  // charges by it and the badges state it.
  try {
    const multiples = await pullAliasUsage();
    setAliasMultiples(multiples);
    await api.setAliasMultiples(multiples);
    if (active) modelPicker.setSelection({ provider: active.provider, model: active.model });
    announcePhoneCatalog();
  } catch {
    /* offline, or an older database: the multiples already held keep working */
  }
  // Each house name's delivery pace, as the dashboard set it: the pacer slows
  // a reply to it, and the pill reports what actually arrived.
  try {
    const paces = await pullAliasPace();
    await api.setAliasPaces(paces);
  } catch {
    /* offline, or an older database: the shelf default keeps working */
  }
  // Each house name's ladder, tok/s bands and fast switch from the dashboard's
  // Models tab: the slider and the switch here, the run's own guard in Rust.
  try {
    const settings = await pullHouseSettings();
    setServerHouseSettings(
      settings.map((entry) => ({
        aliasId: entry.aliasId,
        efforts: entry.efforts,
        fast: entry.fastMin != null && entry.fastMax != null,
        price:
          entry.priceInput != null && entry.priceOutput != null && entry.priceCache != null
            ? ([entry.priceInput, entry.priceOutput, entry.priceCache] as [number, number, number])
            : null,
        free: entry.priceFree
      }))
    );
    await api.setHouseSettings(settings);
    if (active) modelPicker.setSelection({ provider: active.provider, model: active.model });
    announcePhoneCatalog();
  } catch {
    /* offline, or an older database: the compiled settings keep working */
  }
  // Each maker's uploaded logo from the dashboard's Models tab: the picker's
  // marks, the company chips and the pill read it. A name without one keeps
  // the shipped SVG, and a failed pull changes nothing.
  try {
    setServerProviderLogos(await pullProviderLogos());
    if (active) modelPicker.setSelection({ provider: active.provider, model: active.model });
  } catch {
    /* offline, or a database before the logo table: the shipped marks keep working */
  }
  // The picker's "1x" badges: the meter's own rate per house name, read after
  // the multiples above have moved it.
  try {
    setUsageRates(await api.usageRates(HOUSE_ALIAS_MODELS));
    if (active) modelPicker.setSelection({ provider: active.provider, model: active.model });
  } catch {
    /* the badges keep their last figures */
  }
}

/**
 * The account token a house run is billed on, read from the session the auth
 * listener already keeps fresh. A token this close to its expiry is not
 * trusted - the client's own refresh path is asked for a mint instead.
 */
function sessionAccessToken(): string | null {
  const session = authSession;
  if (!session?.access_token) return null;
  const expiresAt = (session.expires_at ?? 0) * 1000;
  if (expiresAt > 0 && expiresAt - Date.now() < 60_000) return null;
  return session.access_token;
}

const KEY_FETCH_TIMEOUT_MS = 8_000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: number | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer !== undefined) window.clearTimeout(timer);
    }),
    new Promise<T>((resolve) => {
      timer = window.setTimeout(() => resolve(fallback), ms);
    })
  ]);
}

async function ensureProviderKey(provider: string | undefined) {
  if (!signedIn || !provider) return;
  if (provider === "hormachuelos") {
    try {
      const token =
        sessionAccessToken() ??
        (await withTimeout(pullProviderKey(provider).catch(() => null), KEY_FETCH_TIMEOUT_MS, null));
      if (token) await api.setRuntimeKey(provider, token);
    } catch {
      /* the engine's own line explains, and nothing is cleared */
    }
    return;
  }
  try {
    if (await withTimeout(api.getApiKeyStatus(provider).catch(() => false), KEY_FETCH_TIMEOUT_MS, false)) return;
  } catch {
    /* the status check is best-effort; the fetch below is the fallback */
  }
  try {
    const key = await withTimeout(pullProviderKey(provider).catch(() => null), KEY_FETCH_TIMEOUT_MS, null);
    if (key) await api.setRuntimeKey(provider, key);
  } catch {
    /* offline: the engine's own line explains, and nothing is cleared */
  }
}

/**
 * The account's window, as the server last reported it. While it is here the
 * app shows the account's numbers - the same ones the account page shows - and
 * stops when they run out. Cleared on sign-out, so a signed-out app falls back
 * to its own tally.
 */
/** The lifetime total is read at most once a minute, after a report lands. */
let lastTotalFetchMs = 0;

async function refreshUsageTotal() {
  if (Date.now() - lastTotalFetchMs < 60_000) return;
  lastTotalFetchMs = Date.now();
  try {
    const total = await pullUsageTotal();
    if (total) usagePanel.setTotal(total.realTokens, total.planTokens, total.since);
  } catch {
    /* the line keeps its last number */
  }
}

async function adoptServerUsage(usage: ServerUsage) {
  accountWindow = usage.window;
  void refreshUsageTotal();
  usagePanel.setWindow(usage.window);
  usagePanel.setRefills(usage.refills);
  scheduleRefillRead(usage.refills);
  try {
    const summary = await api.usageSetServer(
      usage.used,
      usage.limit,
      usage.resetsAt,
      usage.fiveHourUsed,
      usage.fiveHourLimit,
      usage.fiveHourResetsAt,
      usage.models
    );
    usagePanel.applySummary(summary);
  } catch {
    /* the panel keeps its last numbers; the next report tries again */
  }
}

/**
 * Read the account again just after the next moment usage comes back, so the
 * meter (and a "limit reached" notice) updates on its own at 8:00 AM instead of
 * waiting for the app's next report.
 */
let refillReadTimer: number | undefined;
function scheduleRefillRead(refills: ServerUsage["refills"]) {
  window.clearTimeout(refillReadTimer);
  const next = refills?.steps.find((step) => step.at > Date.now());
  if (!next) return;
  const wait = Math.min(next.at - Date.now() + 30_000, 24 * 3_600_000);
  refillReadTimer = window.setTimeout(() => {
    void pullAccountUsage()
      .then((fresh) => (fresh ? adoptServerUsage(fresh) : undefined))
      .catch(() => {});
  }, wait);
}

setServerUsageHandler((usage) => void adoptServerUsage(usage));

// A report the account refuses because this PC was signed out is the one
// failure that no retry fixes - it is put in front of the client instead.
onUsageReportDeviceRefused(showDeviceSignedOutNotice);

/** Local usage counts a plan-less account on the Plus tier; what it shows is the real (missing) plan. */
function shownPlan(summary: UsageSummary): UsageSummary {
  return signedIn && accountKnown && !accountPlan ? { ...summary, plan: "free", planLabel: "No plan" } : summary;
}

usagePanel.onRender = (summary) =>
  sidebar.setUsage(shownPlan(summary), usagePanel.refillText(summary.weekly.limit), accountWindow);
usagePanel.onSyncing = () => sidebar.setUsageSyncing();
// The Usage window shows the plan on Code and Chat, the agents on Bridge.
setUsageSourcePicker(() => (active?.side === "bridge" ? "agents" : "plan"));
setPlanHistoryLoader((days, offsetMinutes) => pullUsageHistory(days, offsetMinutes));
usagePanel.onDetails = () => openUsage("plan");
usagePanel.onSummary = (summary) => {
  setPlanUsage({ planLabel: shownPlan(summary).planLabel, period: accountWindow, fiveHour: summary.fiveHour, weekly: summary.weekly });
  pushUsage(summary);
  // A run may have just spent the last of a window; the chat says so at once.
  const hits = limitHits(summary);
  if (hits.length > 0 && active) showLimitNotice(active, hits);
  // A cap that just filled moves the client on to the next account; ask on
  // every push (throttled) so that happens mid-run, not minutes later.
  void refreshProviderKey();
};

/** The sidebar's account row: name, email and photo from the sign-in (Google fills them in). */
function accountFromSession(session: Session | null) {
  if (!session?.user) return null;
  const meta = (session.user.user_metadata ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    name: text(meta.full_name) || text(meta.name) || text(meta.user_name),
    email: session.user.email ?? "",
    avatarUrl: text(meta.avatar_url) || text(meta.picture) || null
  };
}

const SPEED_METER_EMAIL = "owner@example.invalid";

onAuthChange((session, event) => {
  signedIn = session !== null;
  authSession = session;
  setSpeedMeterVisible((session?.user?.email ?? "").trim().toLowerCase() === SPEED_METER_EMAIL);
  if (sidebar) sidebar.setAccount(accountFromSession(session));
  void refreshWallet().then(queueBoostTour);
  if (!signedIn) accountKnown = false;
  authResolved = true;

  // The cover: the first answer decides splash or gate; later, a sign-out
  // brings the gate back and a sign-in from the gate plays the welcome.
  if (!coverAuthSeen) {
    coverAuthSeen = true;
    if (session) cover.finishSplash();
    else if (!coverInTray) cover.show("gate");
  } else if (event === "SIGNED_OUT" && !coverDismissed) {
    cover.show("gate");
  } else if (session && event === "SIGNED_IN") {
    coverDismissed = false;
    // A sign-in is what clears the signed-out notice; if this PC is refused
    // again later, it is said again.
    deviceSignedOutNoticeShown = false;
    if (cover.isGate) void cover.welcome();
  }

  // Asked on every launch and on every sign-in, before the first run: a PC the
  // account has signed out cannot report, and the gateway refuses the account
  // once enough has gone unreported. One round trip buys an early warning.
  if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
    void thisDeviceAuthorized().then((ok) => {
      if (ok === false) showDeviceSignedOutNotice();
    });
  }

  // Signing out locks every chat's composer; signing in clears the cards the
  // lock left behind.
  for (const controller of controllers.values()) {
    controller.chat.refreshTokenMeter();
    controller.chat.setAuthGate(!signedIn);
    if (signedIn) {
      controller.chat.dismissAuthNotice();
      controller.authNotice = false;
    }
  }
  previewPanel.setAuthGate(!signedIn);
  if (!signedIn) {
    accountPlanLabel = null;
    accountPlan = "";
    adoptPlanLocks();
    trialEndsAt = null;
    lastResetAt = null;
    lastUsageSetAt = null;
    // Signed out means no account to restrict the picker.
    applyAccess(null, null);
    stopAccountWatch();
    // No account, no run: anything mid-flight stops now instead of finishing
    // on a session that is gone.
    for (const controller of controllers.values()) {
      controller.sendSeq = (controller.sendSeq ?? 0) + 1;
      controller.starting = false;
    }
    api.stopAgent().catch(() => {});
    detachAccountUsage();
    // Phone access rides the account session; without one there is nothing to
    // publish and no commands to take, and a live screen share has no viewer.
    stopScreenShare();
    remoteStop();
    // The account's keys go with the session; the next sign-in fetches new ones.
    lastKeyFetchMs = 0;
    for (const provider of PROVIDERS) void api.setRuntimeKey(provider.id, null);
    void api.setBackupRoute(null, null, null, false).catch(() => {});
    void api.setAliasRoutes([]).catch(() => {});
    void api.setRuntimeKey("fusion", null).catch(() => {});
    // The team's answers belong to the account that just left.
    clearFeedbackReplies();
    // An empty chat on screen says right away what it is waiting for.
    if (active && active.chat.snapshotForStorage().length === 0) {
      showLoginNotice(active);
    }
  }
  accountPanel.setSession(session);
  applyPlanStatus();
  // The free Haiku timer follows the account: read for a session, gone without.
  if (!session || event === "INITIAL_SESSION" || event === "SIGNED_IN") void refreshFreeHaiku();
  if (session && (event === "INITIAL_SESSION" || event === "SIGNED_IN")) {
    // Any answer from the team to this account's feedback, waiting since last time.
    void checkFeedbackReplies(true);
    // The ledger is switched, and its windows rendered, before the account's
    // plan is adopted: that adoption pushes usage up, and it must push this
    // account's own numbers, never the ones the previous login left behind.
    void adoptAccountUsage(session.user.id)
      .then(() => afterSignIn())
      .then(() => startAccountWatch());
    // Phone access rides the same session: the PC's row goes up, and when the
    // switch is on the phone gets the chat list straight away.
    void remoteStart(session.user.id).then(() => {
      syncPhoneToggle();
      seedPhoneView();
    });
  }
});

// The signed-in Chrome extension's link when Chrome's native host is not there.
startChromeRelay();

window.addEventListener("focus", () => {
  void refreshProviderKey();
  void refreshAccess(true);
});

let usageRefreshTimer: number | undefined;
function scheduleUsageRefresh() {
  if (usageRefreshTimer !== undefined) return;
  usageRefreshTimer = window.setTimeout(() => {
    usageRefreshTimer = undefined;
    void usagePanel.refresh();
  }, 1_500);
}

function cancelUsageRefresh() {
  if (usageRefreshTimer === undefined) return;
  window.clearTimeout(usageRefreshTimer);
  usageRefreshTimer = undefined;
}
const themeToggle = document.createElement("button");
const sidebarToggle = document.createElement("button");
const inspectorToggle = document.createElement("button");
/** The header's update pill, hidden until a check finds a newer version. */
const updatePill = document.createElement("button");
/** The pill's version half: "Update → 0.1.50" once one is waiting. */
const updatePillVersion = document.createElement("span");
/** The pill's word: "Update", then "Updating" and "Restarting". */
const updatePillLabel = document.createElement("span");

/** The pill counts along while the update card downloads (updater.ts). */
function paintUpdatePill(state: InPlaceState) {
  if (state.kind === "progress") {
    updatePill.dataset["state"] = "updating";
    delete updatePill.dataset["failed"];
    updatePillLabel.textContent = "Updating";
    updatePillVersion.textContent = state.percent === null ? "" : `${state.percent}%`;
    updatePill.style.setProperty("--update-progress", `${state.percent ?? 0}%`);
    updatePill.title = "Downloading the new version";
  } else if (state.kind === "installing") {
    updatePillLabel.textContent = "Restarting";
    updatePillVersion.textContent = "";
    updatePill.style.setProperty("--update-progress", "100%");
    updatePill.title = "Installing - HORMACHUELOS reopens by itself";
  } else if (state.kind === "failed") {
    delete updatePill.dataset["state"];
    updatePill.dataset["failed"] = "1";
    updatePillLabel.textContent = "Update failed";
    updatePillVersion.textContent = "· Retry";
    updatePill.style.removeProperty("--update-progress");
    updatePill.title = "The download did not finish - click to try again";
  }
}
themeToggle.className = "icon-btn theme-toggle";
const projectContext = document.createElement("span");
projectContext.className = "project-context";

/**
 * The panel button. A single click shows or hides the right-hand panel; which
 * pane it holds is decided by the tabs inside it, not by this button.
 */
const panelToggle = document.createElement("button");
panelToggle.className = "icon-btn panel-toggle";
panelToggle.title = "Show or hide the panel";
panelToggle.appendChild(icon("panel", 16));

/** The HORMACHUELOS CLI, shown only in CLI mode. */
const terminalPanel = new TerminalPanel();
/** The Devin CLI, signed in with the user's own Devin account: Devin mode. */
const devinPanel = new TerminalPanel("devin");
// Closing the last CLI tab goes back to the chat instead of an empty pane.
terminalPanel.onEmpty = () => {
  if (viewMode === "split" || viewMode === "cli") setViewMode("chat");
};
devinPanel.onEmpty = () => {
  if (viewMode === "devin") setViewMode("chat");
};

/**
 * Chat | CLI: the two ways to use the app. CLI mode gives the whole chat
 * column to the HORMACHUELOS CLI; Chat is the normal conversation view.
 */
type ViewMode = "chat" | "cli" | "split" | "devin";
const VIEW_MODE_KEY = "hormachuelos.viewMode";
let viewMode: ViewMode = "chat";
/** Each mode's icon, name beside the toggle, and tooltip. */
const VIEW_MODES: Record<ViewMode, { icon: string; name: string; tip: string }> = {
  chat: { icon: "chatRound", name: "Chat", tip: "Chat - the normal conversation" },
  cli: { icon: "terminalBox", name: "CLI", tip: "CLI - the HORMACHUELOS CLI, full size" },
  split: { icon: "columns", name: "Split", tip: "Split - the chat and the CLI side by side" },
  devin: { icon: "spark", name: "Devin", tip: "Devin - the Devin CLI with your own Devin account, full size" }
};
// An icon-only toggle: chat, terminal and split, with a pill that slides to
// the one in use. The names live in the tooltips and for screen readers.
const modeSwitch = document.createElement("div");
modeSwitch.className = "view-mode-switch";
modeSwitch.setAttribute("role", "tablist");
modeSwitch.setAttribute("aria-label", "View");
const modePill = document.createElement("span");
modePill.className = "view-mode-pill";
modePill.setAttribute("aria-hidden", "true");
modeSwitch.appendChild(modePill);
const modeButtons = (["chat", "cli", "split", "devin"] as const).map((mode) => {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("role", "tab");
  button.dataset.mode = mode;
  button.appendChild(icon(VIEW_MODES[mode].icon, 17));
  button.setAttribute("aria-label", VIEW_MODES[mode].name);
  button.title = VIEW_MODES[mode].tip;
  // The lit Split button turns split off again instead of opening another CLI.
  button.addEventListener("click", () => setViewMode(mode === "split" && viewMode === "split" ? "chat" : mode));
  modeSwitch.appendChild(button);
  return button;
});
// Devin mode shows only on a PC where the Devin CLI is installed.
const devinModeButton = modeButtons[3];
devinModeButton.hidden = true;
void api
  .termAvailable("devin")
  .then((yes) => (devinModeButton.hidden = yes !== true))
  .catch(() => {});

/** CLI and Devin modes give the CLI the whole column: the chat is off screen. */
function chatOffScreen(): boolean {
  return viewMode === "cli" || viewMode === "devin";
}

/** The mode's name beside the toggle, so the icons never have to be guessed. */
const modeLabel = document.createElement("span");
modeLabel.className = "view-mode-label";
modeLabel.setAttribute("aria-hidden", "true");

function setViewMode(mode: ViewMode) {
  viewMode = mode;
  // Bridge is always the plain chat view; the Code side gets this view back (showSide).
  if (side === "bridge") return;
  // The main area lays out the chat column and the CLI panel beside it:
  // Chat shows the chat, CLI only the CLI, Split both side by side.
  main.classList.toggle("cli-mode", mode === "cli" || mode === "devin");
  main.classList.toggle("split-mode", mode === "split");
  modeSwitch.dataset.mode = mode;
  modeLabel.textContent = VIEW_MODES[mode].name;
  for (const button of modeButtons) {
    const on = button.dataset.mode === mode;
    button.classList.toggle("active", on);
    button.setAttribute("aria-selected", String(on));
  }
  // Hiding the CLI never ends it: its sessions keep running for the way back.
  terminalPanel.toggle(mode === "cli" || mode === "split");
  devinPanel.toggle(mode === "devin");
  syncContinueInCli();
  // The preview panel and its native page refit to the room that is left.
  window.dispatchEvent(new Event("resize"));
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch {
    /* blocked storage: the mode still holds for this run */
  }
}

/** Chat -> CLI: carry the open chat into a new CLI tab, which starts by reading it. */
const continueInCliButton = document.createElement("button");
continueInCliButton.type = "button";
continueInCliButton.className = "icon-btn continue-in-cli";
continueInCliButton.appendChild(icon("external", 15));
continueInCliButton.setAttribute("aria-label", "Continue in CLI");
continueInCliButton.title = "Continue in CLI - a new CLI tab reads this chat and carries on";
continueInCliButton.hidden = true;

/** The ↗ shows while the chat is on screen (Chat or Split), once it has something to hand over. */
function syncContinueInCli() {
  const hasChat = (active?.chat.messagesSnapshot() ?? []).some(
    (message) => (message.role === "user" || message.role === "assistant") && message.text.trim() !== ""
  );
  continueInCliButton.hidden = chatOffScreen() || !hasChat;
}
continueInCliButton.addEventListener("click", () => {
  const controller = active;
  const chat = controller
    ? chatHandoff(
        controller.title,
        controller.scope,
        controller.chat.messagesSnapshot().map((message) => ({
          role: message.role,
          text: message.role === "assistant" ? withoutAppNotes(message.text) : message.text,
          compaction: message.compaction
        }))
      )
    : "";
  if (!chat) {
    showToast("Nothing to hand over yet - chat first, then continue in the CLI.");
    return;
  }
  terminalPanel.continueFromChat(chat);
  // In Split the CLI is already beside the chat; otherwise switch to it.
  if (viewMode !== "split") setViewMode("cli");
});

/**
 * CLI -> Chat: the newest CLI session lands in a new chat as an attached
 * transcript, with a ready-to-send message the user can still edit.
 */
terminalPanel.onSendToChat = () => void sendCliToChat();
let sendingCliToChat = false;
async function sendCliToChat() {
  if (sendingCliToChat) return;
  sendingCliToChat = true;
  showToast("Reading the CLI session...");
  try {
    const transcript = await api.termCliTranscript();
    const file = await api.saveAttachment("cli-session.md", utf8Base64(transcript));
    // In Split the chat is already beside the CLI; from CLI mode, bring it back.
    if (chatOffScreen()) setViewMode("chat");
    sidebar.groups.closeView();
    // The CLI's work carries on in a Code chat, never a Chat one.
    enterSide("code");
    startNewThread();
    active?.chat.restoreDraft("Continue the work from my CLI session - the transcript is attached.", [file]);
  } catch (error) {
    showToast(String(error).replace(/^Error:\s*/, ""), true);
  } finally {
    sendingCliToChat = false;
  }
}

/**
 * Build battle: two AIs build the same request at once, each in its own copy
 * of the open project (battle.rs), shown side by side in split view. The bar
 * over them keeps one side's changes in the real project, or discards both.
 */
interface Battle {
  id: string;
  a: ChatController;
  b: ChatController;
  /** The chat that was on screen before, to come back to afterwards. */
  before: ChatController | null;
  bar: BattleBar;
}
let battle: Battle | null = null;

const battleButton = document.createElement("button");
battleButton.type = "button";
battleButton.className = "icon-btn battle-toggle";
battleButton.appendChild(icon("swords", 16));
battleButton.setAttribute("aria-label", "Build battle");
battleButton.title = "Build battle - two AIs build the same thing, you keep the best";
battleButton.addEventListener("click", () => {
  if (battle) {
    showToast("A battle is already running - keep a side or discard it first.");
    return;
  }
  if (!project) {
    showToast("Open a project first - a battle builds in copies of it.", true);
    return;
  }
  const models = oneRowPerModel(codeModelOptions(accessProviders, accessModels), null).map((item) => ({
    provider: item.provider,
    model: item.model,
    label: item.label
  }));
  if (models.length === 0) {
    showToast("No models to battle with yet - log in first.", true);
    return;
  }
  const current = active ? { provider: active.provider, model: active.model } : null;
  openBattleDialog(models, current, (prompt, a, b) => void startBattle(prompt, a, b));
});

async function startBattle(prompt: string, a: BattleModel, b: BattleModel) {
  let copies: { id: string; a: string; b: string };
  try {
    showToast("Making two copies of your project...");
    copies = await api.battleStart();
  } catch (error) {
    showToast(String(error).replace(/^Error:\s*/, ""), true);
    return;
  }
  // Each side is its own chat, working in its own copy with its own model.
  const sideA = createController({ scope: copies.a, provider: a.provider, model: a.model, title: `A · ${a.label}` });
  const sideB = createController({ scope: copies.b, provider: b.provider, model: b.model, title: `B · ${b.label}` });
  const before = active;
  if (chatOffScreen()) setViewMode("chat");
  showController(sideA);
  await openInSplit(sideB.id, undefined, copies.b);
  const bar = new BattleBar(
    { a: a.label, b: b.label },
    {
      keep: (side) => void endBattle(side),
      discard: () => void endBattle(null),
      preview: (side) => void previewBattleSide(side)
    }
  );
  chatColumn.appendChild(bar.node);
  battle = { id: copies.id, a: sideA, b: sideB, before, bar };
  void submitPrompt(sideA, prompt);
  void submitPrompt(sideB, prompt);
}

/** Whether this chat is one side of the running battle. */
function isBattleSide(controller: ChatController): boolean {
  return !!battle && (controller === battle.a || controller === battle.b);
}

/**
 * A side's page in the browser pane, beside its chat: the preview server
 * answers `battle-<id>-<side>.localhost` from that side's copy (battle.rs
 * served_root), so the page and its root-relative links load from the copy.
 */
async function previewBattleSide(side: BattleSide) {
  const current = battle;
  if (!current) return;
  const base = await api.previewServerUrl().catch(() => null);
  if (!base) {
    showToast("The preview server is not running, so the page cannot be shown.", true);
    return;
  }
  focusPane(side === "a" ? current.a : current.b);
  await previewPanel.openUrl(`http://battle-${current.id}-${side}.localhost:${new URL(base).port}/`);
}

/** A side's run ended: its chip on the bar says how. */
function battleRunEnded(controller: ChatController, kind: string) {
  if (!battle) return;
  const side = controller === battle.a ? "a" : controller === battle.b ? "b" : null;
  if (side) battle.bar.finish(side, kind === "completed" ? "done" : kind === "cancelled" ? "stopped" : "error");
}

/** Keep one side's changes (or none, with null), then close both sides. */
async function endBattle(winner: BattleSide | null) {
  const current = battle;
  if (!current) return;
  current.bar.setBusy(true);
  // Runs still going stop first, so nothing writes into a copy being removed.
  for (const side of [current.a, current.b]) {
    if (side.running) await api.stopAgent(side.id).catch(() => {});
  }
  try {
    if (winner) {
      const changed = await api.battleKeep(current.id, winner);
      showToast(
        changed > 0
          ? `Kept ${winner.toUpperCase()}: ${changed} file${changed === 1 ? "" : "s"} changed in your project.`
          : `${winner.toUpperCase()} made no changes - nothing to keep.`
      );
      void previewPanel.refreshProjectPages();
    } else {
      await api.battleDiscard(current.id);
      showToast("Battle discarded - your project is unchanged.");
    }
  } catch (error) {
    // Nothing was applied: the copies stay, so the user can retry or discard.
    current.bar.setBusy(false);
    showToast(String(error).replace(/^Error:\s*/, ""), true);
    return;
  }
  battle = null;
  current.bar.node.remove();
  closePane(current.b.id);
  closePane(current.a.id);
  if (current.before) showController(current.before);
  else startNewThread();
}

/**
 * Phone access. The button lights while the switch is on, so the desk can see
 * at a glance whether this machine is reachable from a phone.
 */
/**
 * Customize: the user's skills. The composer's "/" menu offers every skill
 * that is switched on, and follows the open project's own skills.
 */
const customizePanel = new CustomizePanel({
  project: () => project,
  // Skills are the Code side's: a Chat chat has no "/" menu and no save_skill.
  useSkill: (name) => {
    void codeChat().then((target) => {
      if (!target) return;
      target.chat.input.value = `/${name} `;
      target.chat.focusInput();
    });
  },
  makeSkillFromChat: () => {
    void codeChat().then((target) => {
      if (!target) return;
      void submitPrompt(
        target,
        "Make a reusable skill from this chat: look at what we did and how I wanted it done, then save it with save_skill (a short name, a one-line description of when to use it, and clear step-by-step instructions with the rules we settled on). Tell me its name when it is saved."
      );
    });
  },
  changed: () => void refreshSkillCommands(),
  openExternal: (url) => void api.openExternal(url).catch(() => {}),
  modsChanged: () => void refreshMods()
});

/** The Code composer's Connectors button: the ones on, each with its switch, and Connect for the rest. */
const connectorsMenu = new ConnectorsMenu({
  manage: (target) => void customizePanel.connect(target),
  fail: (message) => showToast(message, true)
});

/** The Chat composer's Connectors button: only the connectors Chat may use, and hand-added ones. */
const chatConnectorsMenu = new ConnectorsMenu(
  { manage: (target) => void customizePanel.connect(target), fail: (message) => showToast(message, true) },
  true
);

/**
 * Settings: the sidebar's one window for the look, computer use, the approval
 * level, Customize, Providers, memory, phone access, the account and the version. The old
 * hidden Settings modal (model, key, endpoint, steps) stays as it was.
 */
const settingsPanel = new SettingsPanel({
  theme: () => normalTheme(document.documentElement.dataset["theme"]),
  setTheme: (theme: ThemeName) => void saveTheme(theme),
  approval: () => settings?.approval ?? "auto",
  setApproval: async (level) => {
    await changeApproval(level);
    // changeApproval keeps the old level when saving fails; say so to Settings.
    if (settings?.approval !== level) throw new Error("the approval level was not saved");
  },
  replyLength: () => settings?.replyLength ?? "short",
  setReplyLength: changeReplyLength,
  customize: customizePanel,
  editPersonalMemory: () => editMemory("personal", { path: "", name: "", folder: "" } as ProjectInfo),
  projectName: () => projects.find((info) => info.path === project)?.name ?? null,
  editProjectMemory: async () => {
    const info = projects.find((entry) => entry.path === project);
    if (info) await editMemory("project", info);
  },
  usage: () => usagePanel.node,
  phoneOn: () => remoteEnabled(),
  openPhone: () => phonePanel.open(),
  account: async () => {
    const session = await currentSession().catch(() => null);
    // A trial date can outlive the trial (a paying account that once had one),
    // so the line only shows while the account is actually on its trial.
    const ends = accountPlan === "trial" ? trialEndLabel() : null;
    return {
      signedIn,
      email: session?.user?.email ?? null,
      // While the account is still loading, the plan is not known yet - a
      // slow first request must not read as "No plan yet" to a paying client.
      plan: accountPlanLabel ?? (signedIn && !accountKnown ? "Loading your plan..." : null),
      ends: ends ? `Free trial ends ${ends}` : null
    };
  },
  logIn: () =>
    openAccountModal({
      onSignedIn: () => void afterSignIn(),
      openExternal: (url) => void api.openExternal(url).catch(() => {})
    }),
  resetCards: () => pullResetCards(),
  useResetCard: async () => {
    const result = await useResetCard();
    // The meters the card just cleared, read now rather than at the next report.
    const fresh = await pullAccountUsage().catch(() => null);
    if (fresh) await adoptServerUsage(fresh);
    await usagePanel.refresh(true);
    return result;
  },
  logOut: () => void logOut(),
  version: () => appVersion,
  checkForUpdates: () => checkForUpdatesNow(),
  sendFeedback: () => openFeedbackBox(),
  startTour: () => startWelcomeTour(),
  openExternal: (url) => void api.openExternal(url).catch(() => {}),
  connectProvider: (provider) => openConnect(provider),
  providersChanged: () => void refreshConnectedProviders(),
  bridgeSide: () => side === "bridge",
  bridgeProvidersChanged: () => {
    invalidateUsageCache();
    void refreshBridgeAgents(false);
  }
});

/** The user's custom commands and modes, as last read. */
let mods: ModsData = { commands: [], modes: [] };
/** Where the picked custom mode is remembered across restarts. */
const CUSTOM_MODE_KEY = "horma.customMode";

function readCustomMode(): string | null {
  try {
    return localStorage.getItem(CUSTOM_MODE_KEY);
  } catch {
    return null;
  }
}

function writeCustomMode(id: string | null) {
  try {
    if (id) localStorage.setItem(CUSTOM_MODE_KEY, id);
    else localStorage.removeItem(CUSTOM_MODE_KEY);
  } catch {
    /* the pick lasts for this session */
  }
}

async function refreshMods() {
  try {
    mods = await api.modsGet();
  } catch {
    return;
  }
  for (const controller of controllers.values()) controller.chat.setCustomCommands(mods.commands);
  modePicker?.setCustomModes(mods.modes, readCustomMode());
}

/** The picked custom mode's name and instructions, for a run request. */
function customModeFields(): { customModeName?: string; customModeInstructions?: string } {
  const id = modePicker?.customMode;
  const mode = id ? mods.modes.find((item) => item.id === id) : undefined;
  return mode ? { customModeName: mode.name, customModeInstructions: mode.instructions } : {};
}

/**
 * "/name words" for one of the user's commands becomes its saved prompt, the
 * words going where it says {input} (or after it). Anything else is unchanged.
 */
function expandCustomCommand(text: string): string {
  const match = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return text;
  const command = mods.commands.find((item) => item.name === match[1]);
  if (!command) return text;
  const input = (match[2] ?? "").trim();
  if (command.prompt.includes("{input}")) return command.prompt.split("{input}").join(input);
  return input ? `${command.prompt}\n\n${input}` : command.prompt;
}

/** The skills switched on, as the "/" menus last heard them. */
let skillCommands: Array<{ name: string; description: string }> = [];

async function refreshSkillCommands() {
  try {
    const skills = await api.skillsList(project);
    skillCommands = skills.filter((skill) => skill.enabled && !skill.locked);
    for (const controller of controllers.values()) controller.chat.setSkillCommands(skillCommands);
  } catch {
    /* the menu keeps what it had */
  }
}

/**
 * Run on phone: shown only while the open project is an Expo app. It opens the
 * panel that starts Expo and shows the QR code for Expo Go.
 */
const expoPanel = new ExpoPanel();
const expoButton = document.createElement("button");
expoButton.type = "button";
expoButton.className = "expo-btn";
expoButton.title = "Run this app on your phone with Expo Go";
expoButton.append(icon("phone", 14), " Run on phone");
expoButton.hidden = true;
expoButton.addEventListener("click", () => void expoPanel.open());

/** Show Run on phone for an Expo project, hide it for anything else. */
async function syncExpoButton() {
  const path = project;
  expoPanel.setProject(path);
  if (!path) {
    expoButton.hidden = true;
    return;
  }
  try {
    const expo = await api.expoDetect(path);
    // The project may have changed while the check ran.
    if (project === path) expoButton.hidden = !expo;
  } catch {
    expoButton.hidden = true;
  }
}

const phoneToggle = document.createElement("button");
phoneToggle.className = "icon-btn phone-toggle";
phoneToggle.appendChild(icon("phone", 16));
phoneToggle.addEventListener("click", () => phonePanel.open());

function syncPhoneToggle() {
  const on = remoteEnabled();
  phoneToggle.classList.toggle("active", on);
  phoneToggle.title = on ? "Phone access is on" : "Phone access";
}
syncPhoneToggle();

function syncPanelState() {
  const open = previewPanel.isOpen();
  panelToggle.classList.toggle("active", open);
  panelToggle.title = open ? "Hide the panel" : "Show the panel";
}

panelToggle.addEventListener("click", () => {
  previewPanel.toggle();
  syncPanelState();
});

// Esc stops a run, as Stop does: the chat the cursor is in, else the chat on
// screen, else the side chat showing beside it. Anything open - a dialog, a
// menu, a picture - takes the key first (see esc-stop.ts).
installEscToStop(() => {
  const focus = document.activeElement;
  const sideInFocus = previewPanel.sideChatHolding(focus);
  if (sideInFocus) return sideInFocus;
  if (active?.chat.running) return active.chat;
  return previewPanel.shownSideChat();
});

// Ctrl+M: toggle hands-free microphone dictation on the active chat composer.
document.addEventListener("keydown", (event) => {
  if (event.repeat || event.altKey || event.shiftKey) return;
  if (!(event.ctrlKey || event.metaKey)) return;
  if (event.key.toLowerCase() !== "m") return;
  if (!active?.chat || document.querySelector(".settings-overlay")) return;
  event.preventDefault();
  active.chat.toggleDictation();
});

// The keyboard shortcuts still open the panel straight on a chosen pane.
// The panel is the Code side's: on the Chat side they do nothing.
document.addEventListener("keydown", (event) => {
  if (side === "chat") return;
  if (side === "code" && event.ctrlKey && event.altKey && event.key.toLowerCase() === "s") {
    event.preventDefault();
    previewPanel.open("sidechat");
    syncPanelState();
  } else if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === "t") {
    event.preventDefault();
    previewPanel.open("browser");
    syncPanelState();
  }
});
previewPanel.onOpen = () => syncPanelState();
previewPanel.onClose = () => syncPanelState();
// The panel's "Open a tab" list: the project view becomes its Project tab;
// Terminal and Phone open where they live (Split view, Phone access).
workspace.setProjectPath(() => (side === "bridge" ? (active?.bridgeCopy ?? active?.scope ?? null) : project));
workspace.setChangesSource(() => ({
  project: side === "bridge" ? (active?.bridgeCopy ?? active?.scope ?? null) : (active?.scope ?? project),
  changes: active?.chat.changedFiles() ?? []
}));
previewPanel.project = workspace;
previewPanel.onOpenTerminal = () => setViewMode("split");
previewPanel.onOpenPhone = () => phonePanel.open();

// The phone's live view can watch this window itself: its tab strip and side
// chats are the app's own page, and the page inside it is the pane's view.
setPhonePanelSource({
  view: () => previewPanel.phoneView(),
  focus: (id) => previewPanel.focusTab(id)
});
// The phone's live preview hears the window's own news and acts through it.
setPhonePreviewPanel(previewPanel);
previewPanel.onPhoneSignal = phonePreviewSignal;
// The window itself never scrolls (each pane scrolls on its own). A focus that
// lands on a box reaching below the window, such as the composer in a narrow
// chat column, would otherwise push the whole app up and off its own crop.
window.addEventListener("scroll", () => {
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
});
// A watching phone sees the chat it asked about: its run's page shows on the
// desk only while that chat is open there.
onPhonePreviewShowChat((id) => {
  // A chat running in this window has its controller; nothing else is opened
  // for a phone (its side would be a guess).
  const known = controllers.get(id);
  if (!known || active === known) return;
  loadToken++;
  showController(known);
});
// The phone offers the live preview only while this desk's switch allows it.
onPhonePreviewSetting(() => announcePhoneCatalog());
// The phone's Control button follows this desk's switch and full potential.
watchPhoneControl(() => announcePhoneCatalog());
onPhoneBridgeSetting(() => {
  // The phone needs the agent list the moment it may use it.
  if (phoneBridgeAllowed() && bridgeAgents.length === 0) void refreshBridgeAgents();
  announcePhoneCatalog();
  for (const session of approvalSessions()) syncPhoneConfirm(session);
});

async function changeModel(selection: ModelSelection) {
  const current = settings;
  if (!current) return;
  // A Code model never lands on a Chat-side chat (the model card's Use can run on either side).
  const target = active?.side === "code" ? active : null;
  const previous: ModelSelection = target
    ? { provider: target.provider, model: target.model }
    : { provider: current.provider, model: current.model };
  // The chat on screen adopts the pick immediately: that is the model its next
  // message runs with, whether or not the app-wide default saves. Any run
  // already in flight keeps the model it was sent with.
  if (target) {
    target.provider = selection.provider;
    target.model = selection.model;
    target.chat.setActiveModel(selection.provider, selection.model);
    target.chat.setFusion(settings?.fusion ?? false);
    previewPanel.setModel(selection.provider, selection.model);
  }
  try {
    settings = await api.saveSettings({
      provider: selection.provider,
      model: selection.model,
      // A custom base URL belongs to the provider it was entered for; do not
      // carry it across a provider switch or the new provider gets the wrong host.
      baseUrl: selection.provider === current.provider ? current.baseUrl : null,
      maxIterations: current.maxIterations,
      theme: current.theme
    });
    modelPicker.setFast(settings.fastMode ?? false);
    modelPicker.setFusion(settings.fusion ?? false);
    modelPicker.clearError();
    // Each model keeps its own level: the picker and the chat show the new
    // model's, held to what the name sells.
    modelPicker.setEffort(codeEffortFor(selection.provider, selection.model));
    if (target) target.chat.setEffort(codeEffortFor(selection.provider, selection.model));
    if (target) {
      // Same conversation, new window: the context meter re-reads its size.
      target.chat.setContextLimit(selection.model);
      // The pick is the global default for new chats, and this chat's own
      // model survives a restart.
      void persistThread(target);
    }
    announcePhoneCatalog();
  } catch {
    if (target) {
      target.provider = previous.provider;
      target.model = previous.model;
      target.chat.setActiveModel(previous.provider, previous.model);
      previewPanel.setModel(previous.provider, previous.model);
    }
    modelPicker.setSelection(previous);
    modelPicker.setError("Model not saved");
  }
}

/** The connected providers as last read, so a restart shows them at once. */
const CONNECTED_CACHE_KEY = "hormachuelos.connectedProviders";

function cachedConnected(): ConnectedProvider[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CONNECTED_CACHE_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as ConnectedProvider[]) : [];
  } catch {
    return [];
  }
}

/**
 * Read which providers the user connected and the models each key reaches,
 * then rebuild the menu. A provider whose list cannot be read right now
 * (offline, a slow provider) keeps the rows it had; a refused key or one that
 * is gone shows none.
 */
// Refreshes overlap (start, a connect, a disconnect); only the newest may write.
let connectedGeneration = 0;
async function refreshConnectedProviders() {
  const generation = ++connectedGeneration;
  const previous = new Map(cachedConnected().map((entry) => [entry.id, entry]));
  try {
    setCustomConnectProviders(await api.customProviders());
  } catch {
    /* keep the hand-added rows already known */
  }
  const found = await Promise.all(
    orderedConnectProviders()
      .filter((provider) => provider.id !== HOUSE_PROVIDER && provider.id !== CUSTOM_ADD_ID)
      .map(async (provider): Promise<ConnectedProvider | null> => {
        // A provider added by hand is connected by being there: many need no key.
        if (!provider.custom) {
          try {
            const state = await api.apiKeyState(provider.id);
            if (!state.stored && !state.environment) return null;
          } catch {
            return previous.get(provider.id) ?? null;
          }
        }
        try {
          const models = await api.providerModels(provider.id);
          return { id: provider.id, label: provider.name, models };
        } catch (error) {
          if (/refused this key/i.test(String(error))) return null;
          return previous.get(provider.id) ?? null;
        }
      })
  );
  if (generation !== connectedGeneration) return;
  const list = found.filter((entry): entry is ConnectedProvider => entry !== null);
  setConnectedProviders(list);
  try {
    localStorage.setItem(CONNECTED_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* storage refused: the next start reads the keys again */
  }
  modelPicker.refreshConnected();
  announcePhoneCatalog();
}

// The last-known rows first, before any chat is restored, so a chat on the
// user's own key keeps its pick; the keys themselves are read right after.
setConnectedProviders(cachedConnected(), false);
modelPicker = new ModelPicker(changeModel);
// A Chat-side pick is the chat's own and the next new Chat chat's; the Code
// side's default (settings.model) is never touched from here.
chatModelMenu = new ChatModelMenu((id) => {
  const controller = active;
  if (!controller || controller.side !== "chat") return;
  controller.provider = HOUSE_PROVIDER;
  controller.model = id;
  controller.chat.setActiveModel(HOUSE_PROVIDER, id);
  controller.chat.setContextLimit(id);
  chatModelPick = id;
  try {
    localStore()?.setItem(CHAT_MODEL_KEY, id);
  } catch {
    /* the pick holds for this run */
  }
  chatModelMenu.set(id, chatLock);
  chatModelMenu.setEffort(chatEffortFor(id));
  if (controller.persisted) void persistThread(controller);
}, (level) => {
  // The level belongs to the open chat's model; other models keep theirs.
  const controller = active;
  if (controller?.side === "chat") {
    rememberModelEffort(effortKey("chat", HOUSE_PROVIDER, controller.model), level);
  } else {
    chatEffort = level;
    saveChatEffort(localStore(), level);
  }
  chatModelMenu.setEffort(level);
}, {
  // The same answer length Settings sets, for every model.
  get: () => settings?.replyLength ?? "short",
  set: (length) =>
    changeReplyLength(length).catch((error) => {
      showToast(`Could not save the answer length: ${String(error)}`, true);
      throw error;
    })
});
chatModelMenu.setEffort(chatEffort);
// The effort slider lives inside the model menu; moving it saves immediately.
modelPicker.onEffortChange = (level) => void changeEffort(level);
// The menu shows the free Haiku timer, so opening it reads the day afresh.
modelPicker.onMenuOpen = () => void refreshFreeHaiku();
modelPicker.onStartFreeHour = () => void startFreeHourNow();
// The Connect screen, from the picker's "Connect a provider" entry or from
// Settings > Providers. Its three steps are the same one the CLI's /connect
// takes: provider, method, key.
async function openConnect(start?: string): Promise<boolean> {
  // Set from inside the screen, so TS must not narrow it to its first value.
  let picked = null as ModelSelection | null;
  const changed = await openConnectScreen(
    {
      signedIn: () => signedIn,
      email: () => authSession?.user?.email ?? "",
      // The real sign-in: the same device-code modal every other door uses.
      signIn: () => openSignIn(false),
      openExternal: (url) => void api.openExternal(url).catch(() => {}),
      useModel: (provider, model) => {
        picked = { provider, model };
      }
    },
    start
  );
  // A key saved or removed changes what the model menu can offer.
  const refreshed = changed ? refreshConnectedProviders() : Promise.resolve();
  if (picked) {
    // The pick waits for the menu to know the key's rows, so the pill names it.
    await refreshed;
    modelPicker.setSelection(picked);
    await changeModel(picked);
  }
  return changed;
}
modelPicker.onConnect = () => void openConnect();
void refreshConnectedProviders();
// The fast switch on GPT 6.1 Sol saves as soon as it flips.
modelPicker.onFastChange = (on) => void changeFast(on);
// Fusion on Claude Opus 5.5 and Sonnet 5.5 saves the same way.
modelPicker.onFusionChange = (on) => void changeFusion(on);

async function changeFusion(on: boolean) {
  const current = settings;
  if (!current) return;
  try {
    settings = await api.saveSettings({
      provider: current.provider,
      model: current.model,
      baseUrl: current.baseUrl,
      maxIterations: current.maxIterations,
      fusion: on
    });
    modelPicker.setFusion(settings.fusion ?? false);
    // The transcript hides its MAX badge while Fusion is on: the stored effort
    // is not what a fused run uses.
    active?.chat.setFusion(settings.fusion ?? false);
  } catch {
    modelPicker.setFusion(!on);
    active?.chat.setFusion(!on);
    workspace.appendConsole("stderr", "Could not save Fusion.");
  }
}

async function changeFast(on: boolean) {
  const current = settings;
  if (!current) return;
  try {
    settings = await api.saveSettings({
      provider: current.provider,
      model: current.model,
      baseUrl: current.baseUrl,
      maxIterations: current.maxIterations,
      fastMode: on
    });
    modelPicker.setFast(settings.fastMode ?? false);
    modelPicker.setFusion(settings.fusion ?? false);
  } catch {
    modelPicker.setFast(!on);
    workspace.appendConsole("stderr", "Could not save fast mode.");
  }
}

/**
 * Save the reasoning effort for the open chat's model only: another chat on
 * another model keeps its own level (side.ts effortKey). With no Code chat
 * open, the stored level - where a model with no pick of its own starts - is
 * what changes.
 */
async function changeEffort(level: string) {
  const current = settings;
  if (!current) return;
  const target = active && active.side !== "chat" ? active : null;
  if (target) {
    rememberModelEffort(effortKey("code", target.provider, target.model), level);
    syncEffortLevel();
    announcePhoneCatalog(level);
    return;
  }
  rememberModelEffort(CODE_DEFAULT_EFFORT_KEY, level);
  try {
    settings = await api.saveSettings({
      provider: current.provider,
      model: current.model,
      baseUrl: current.baseUrl,
      maxIterations: current.maxIterations,
      reasoningEffort: level
    });
    // The phone's own picker shows this level too.
    syncEffortLevel();
    announcePhoneCatalog(level);
  } catch {
    modelPicker.setEffort(current.reasoningEffort ?? DEFAULT_EFFORT);
    workspace.appendConsole("stderr", "Could not save the reasoning effort.");
  }
}

/**
 * Ultra's friendlier transcript, and Fast's and Agentic's stay-then-fold ones,
 * are view flags, mirrored onto every chat the moment the mode changes; the run
 * is untouched.
 */
function syncTranscriptMode(mode: AgentMode) {
  const on = mode === "ultra";
  const fast = mode === "fast";
  const agentic = mode === "agentic";
  // A chat with its own mode (a split pane's) keeps it; the rest follow `mode`.
  for (const controller of controllers.values()) {
    // Chat-side and Bridge chats have no HORMACHUELOS view modes: they keep their own look.
    if (controller.side === "chat" || controller.side === "bridge") continue;
    const own = controller.mode ?? mode;
    controller.chat.setUltra(own === "ultra");
    controller.chat.setFast(own === "fast");
    controller.chat.setAgentic(own === "agentic");
  }
  previewPanel.setUltra(on);
  previewPanel.setFast(fast);
  previewPanel.setAgentic(agentic);
}

/**
 * The effort level is a view flag on the transcript as well: the house model at
 * its top tier reads lean, each step note keeping to one line while the run
 * works. It is mirrored onto every chat the moment the level changes, like the
 * mode - the run itself reads the level from settings.
 */
function syncEffortLevel() {
  for (const controller of controllers.values()) {
    // Each chat hears its own model's level, held to what the name sells.
    controller.chat.setEffort(
      controller.side === "chat"
        ? chatEffortFor(controller.model)
        : codeEffortFor(controller.provider, controller.model)
    );
  }
}

/**
 * Goal mode is off by default: no mode arms the goal bar on its own. A goal
 * starts only when the person asks for one with /goal. A mode change puts
 * away any invitation still showing from an earlier version.
 */
function syncGoalArming(_mode: AgentMode) {
  for (const controller of controllers.values()) {
    if (!controller.goalArmed) continue;
    controller.goalArmed = false;
    controller.chat.setGoalArmed(false);
  }
}

/**
 * Seeds the composer mode. "none" is the default, and only an explicit mode
 * choice changes how a run behaves.
 */
async function changeAgentMode(mode: AgentMode, keepCustom = false) {
  // Picking a built-in mode leaves the user's own one.
  if (!keepCustom) writeCustomMode(null);
  // The pick is the chat on screen's own (each split pane keeps its own), and the default for new chats.
  // A phone's pick can land while a Chat chat is on screen: that chat takes no mode.
  if (active?.side === "code") active.mode = mode;
  syncTranscriptMode(mode);
  syncGoalArming(mode);
  const current = settings;
  if (!current) return;
  try {
    settings = await api.saveSettings({
      provider: current.provider,
      model: current.model,
      baseUrl: current.baseUrl,
      maxIterations: current.maxIterations,
      agentMode: mode
    });
    // The phone's own chip shows this mode too.
    announcePhoneCatalog();
  } catch {
    workspace.appendConsole("stderr", "Could not save the mode.");
  }
}

modePicker = new ModePicker(
  (mode) => void changeAgentMode(mode),
  (level) => void changeApproval(level)
);
// The model menu's Session mode row shows the approval level and opens this menu.
modelPicker.sessionMode = () => modePicker.approvalOption;
modelPicker.onOpenMode = () => modePicker.openMenu();
// The user's own mode runs as its base mode, with its instructions added.
modePicker.onCustom = (id) => {
  const mode = mods.modes.find((item) => item.id === id);
  if (!mode) return;
  writeCustomMode(id);
  const base = mode.base as AgentMode;
  modePicker.setSelection(base);
  void changeAgentMode(base, true);
};
void refreshMods();

/** The answer length (Settings and the Chat menu), from the next reply on. */
async function changeReplyLength(length: ReplyLength) {
  await api.setReplyLength(length);
  if (settings) settings.replyLength = length;
}

/** The approval level, from the mode menu. A reply already running picks it
 *  up at its next step. */
async function changeApproval(level: ApprovalLevel) {
  try {
    settings = await api.setApproval(level);
    modePicker.setApproval(settings.approval);
    syncSplitPickerFaces();
  } catch (error) {
    modePicker.setApproval(settings?.approval);
    syncSplitPickerFaces();
    workspace.appendConsole("stderr", `Could not save the approval level: ${String(error)}`);
  }
}

/** The three looks, in the order the header button walks them. */
const THEMES = ["light", "gray", "dark"] as const;
type Theme = (typeof THEMES)[number];

function normalTheme(value: string | undefined): Theme {
  // Paper was retired; anyone who had it gets Gray.
  if (value === "paper") return "gray";
  return (THEMES as readonly string[]).includes(value ?? "") ? (value as Theme) : "light";
}

// The header button opens Appearance: the look and the theme colour.
themeToggle.appendChild(icon("palette", 16));
themeToggle.title = "Appearance";

function applyTheme(value: string) {
  const theme = normalTheme(value);
  document.documentElement.dataset["theme"] = theme;
  // The theme colour is mixed from each look's own tokens, so it is painted
  // again on every switch.
  applyThemeColor();
  // Diagrams follow the look.
  redrawDiagrams();
}

themeToggle.addEventListener("click", () => {
  toggleAppearance(themeToggle, {
    look: () => normalTheme(document.documentElement.dataset["theme"]),
    setLook: (look) => void saveTheme(look),
    // The chat's own model menu opens in the style just picked, beside the popover.
    previewPicker: () => modelPicker.previewMenu()
  });
});
// A new theme colour re-colours the diagrams too.
installThemeColor(() => redrawDiagrams());

/** "Send feedback": the header button, Settings, and a reply to the team's answer. */
function openFeedbackBox() {
  openFeedback({
    send: async (message) => submitFeedback(message + (await recoveryNote()), appVersion),
    openExternal: (url) => void api.openExternal(url).catch(() => {}),
    // The conversations with the team, under the form: their replies from
    // Telegram, and a Reply that answers them from here.
    thread: () => pullFeedbackThread(),
    replyToTeam: (replyId, message) => replyToTeam(replyId, message, appVersion),
    markRead: async (ids) => {
      await markFeedbackRepliesRead(ids);
      feedbackRepliesSeen();
    }
  });
}

// The team answers feedback from Telegram; a dot on the feedback button says
// a reply is waiting in the Send feedback window.
installFeedbackReplies({ pull: () => pullFeedbackReplies() });

/** Show a look and keep it for the next start: the header button and Settings. */
async function saveTheme(next: Theme) {
  applyTheme(next);
  const current = settings;
  if (current) {
    settings = await api.saveSettings({
      provider: current.provider,
      model: current.model,
      baseUrl: current.baseUrl,
      maxIterations: current.maxIterations,
      theme: next
    }).catch(() => current);
  }
}

sidebarToggle.addEventListener("click", () => {
  const collapsed = sidebar.toggleCollapsed();
  sidebarToggle.classList.toggle("active", collapsed);
  // A wider sidebar leaves a narrower window for the preview panel.
  previewPanel.refitWidth();
});

inspectorToggle.addEventListener("click", () => {
  const open = workspace.node.classList.toggle("open");
  inspectorToggle.classList.toggle("active", open);
  // Opening the panel is what triggers the file tree load.
  if (open) workspace.setTab(workspace.currentTab);
});

/** The name the app shows for a project: the user's, else the folder's. */
function projectLabel(path: string): string {
  return settings?.projectNames?.[path] || path.split(/[\\/]/).pop() || path;
}

/**
 * At launch: when this copy is older than the oldest version the server still
 * supports, say so in a card with an Update button (see update-required.ts).
 * The button runs the same update as the header's pill; if the updater cannot
 * find the release, it opens the download page instead.
 */
async function warnIfUnsupported() {
  if (import.meta.env.DEV) return;
  const [current, minimum] = await Promise.all([
    getVersion().catch(() => ""),
    pullMinAppVersion()
  ]);
  if (!current || !minimum || !isOlderThan(current, minimum)) return;
  window.setTimeout(() => {
    showUpdateRequired(current, minimum, {
      onUpdate: () => {
        void checkForUpdatesNow()
          .then((found) => {
            if (found) requestUpdatePrompt();
            else throw new Error("no update found");
          })
          .catch(() => {
            void api
              .openExternal("https://hormachuelos.vercel.app/downloads/HORMACHUELOS-Setup.exe")
              .catch(() => {});
          });
      },
      onClose: () => {}
    });
  }, 1200);
}

function updateProjectContext() {
  void syncExpoButton();
  void refreshSkillCommands();
  // The approval level shows on the mode pill, so this is only about where.
  if (project) {
    projectContext.textContent = `Project - ${projectLabel(project)}`;
    projectContext.title = project;
  } else {
    projectContext.textContent = "No project";
    projectContext.title = settings?.workspaceDir
      ? `Chats work in ${settings.workspaceDir} until you open a project`
      : "Chats work in Documents\\HORMACHUELOS until you open a project";
  }
}

/** The running build, for feedback notes; empty outside Tauri. */
let appVersion = "";

function buildHeader() {
  const header = document.createElement("header");
  header.className = "app-header";

  // The build stamp in the middle: which version is actually running. When an
  // update is found the stamp grows a small pill - "Update → 0.1.50" - which
  // is the whole announcement and opens the update card on a click.
  const versionStamp = document.createElement("span");
  versionStamp.className = "app-version";
  const versionText = document.createElement("span");
  versionStamp.appendChild(versionText);
  void getVersion()
    .then((version) => {
      appVersion = version;
      versionText.textContent = `v${version}`;
    })
    .catch(() => {
      /* Not inside Tauri - no stamp. */
    });
  updatePillLabel.className = "update-pill-label";
  updatePillLabel.textContent = "Update";
  updatePillVersion.className = "update-pill-version";
  updatePill.type = "button";
  updatePill.className = "update-pill";
  updatePill.title = "Update HORMACHUELOS";
  updatePill.hidden = true;
  updatePill.append(updatePillLabel, updatePillVersion);
  // A click shows what is new first; the card's "Update and restart" does the
  // rest, and the pill counts along (paintUpdatePill).
  updatePill.addEventListener("click", () => {
    if (updatePill.dataset["state"] === "updating") return;
    requestUpdatePrompt();
  });
  versionStamp.appendChild(updatePill);

  sidebarToggle.title = "Collapse or show the sidebar";
  sidebarToggle.className = "icon-btn";
  sidebarToggle.appendChild(icon("menu", 16));
  inspectorToggle.title = "Show or hide the inspector";
  inspectorToggle.className = "icon-btn";
  inspectorToggle.appendChild(icon("panel", 16));

  const brand = document.createElement("div");
  brand.className = "brand";
  brand.appendChild(icon("spark", 18));
  const brandName = document.createElement("span");
  brandName.textContent = "HORMACHUELOS";
  brand.appendChild(brandName);
  const spacer = document.createElement("div");
  spacer.className = "header-spacer";
  header.appendChild(sidebarToggle);
  if (SHOW_HEADER_TITLE) {
    header.appendChild(brand);
    header.appendChild(projectContext);
  }
  header.appendChild(modeSwitch);
  header.appendChild(modeLabel);
  header.appendChild(continueInCliButton);
  header.appendChild(battleButton);
  header.appendChild(spacer);
  header.appendChild(versionStamp);
  header.appendChild(expoButton);
  if (SHOW_INSPECTOR) header.appendChild(inspectorToggle);
  header.appendChild(phoneToggle);
  header.appendChild(panelToggle);
  header.appendChild(themeToggle);
  if (IS_WINDOWS) addWindowButtons(header, modeLabel, spacer, versionText);
  return header;
}

/**
 * Windows: the system title bar is off (lib.rs), so the header is the title
 * bar - its empty parts drag the window (double-click maximizes) and it ends
 * with minimize, maximize and close. Close goes through the same close
 * handler as before (tray or quit).
 */
function addWindowButtons(header: HTMLElement, ...dragParts: HTMLElement[]) {
  header.classList.add("app-header-titlebar");
  for (const part of [header, ...dragParts]) part.setAttribute("data-tauri-drag-region", "");
  const win = getCurrentWindow();
  const glyphs: Record<string, string> = {
    min: '<path d="M0 5.5h10" />',
    max: '<rect x="0.5" y="0.5" width="9" height="9" />',
    restore: '<path d="M2.5 0.5h7v7M0.5 2.5h7v7h-7z" />',
    close: '<path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />'
  };
  const buttons = document.createElement("div");
  buttons.className = "win-buttons";
  let maxButton: HTMLButtonElement | null = null;
  const syncMaximized = async () => {
    if (!maxButton) return;
    const max = await win.isMaximized().catch(() => false);
    const label = max ? "Restore" : "Maximize";
    maxButton.title = label;
    maxButton.setAttribute("aria-label", label);
    maxButton.innerHTML = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1">${max ? glyphs.restore : glyphs.max}</svg>`;
  };
  const add = (kind: string, label: string, act: () => Promise<void>) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `win-button win-${kind}`;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1">${glyphs[kind]}</svg>`;
    button.addEventListener("click", () => void act().catch(() => {}));
    buttons.appendChild(button);
    return button;
  };
  add("min", "Minimize", () => win.minimize());
  maxButton = add("max", "Maximize", async () => {
    await win.toggleMaximize();
    await syncMaximized();
  });
  add("close", "Close", () => win.close());
  header.appendChild(buttons);
  void syncMaximized();
  void win.onResized(() => void syncMaximized());
}

const header = buildHeader();
const announcementBar = new AnnouncementBar({
  openExternal: (url) => void api.openExternal(url).catch(() => {}),
  onPopup: async () => {
    const win = getCurrentWindow();
    windowShown = true;
    await win.show().catch(() => {});
    await win.unminimize().catch(() => {});
    await win.setFocus().catch(() => {});
    await win.requestUserAttention(UserAttentionType.Informational).catch(() => {});
  }
});
let lastAnnouncementFetchMs = 0;
async function refreshAnnouncement(): Promise<void> {
  lastAnnouncementFetchMs = Date.now();
  const row = await pullAppAnnouncement().catch(() => null);
  if (row) announcementBar.update(row, { live: false });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (Date.now() - lastAnnouncementFetchMs < 60_000) return;
  void refreshAnnouncement();
});
const main = document.createElement("div");
main.className = "main-area";
const chatColumn = document.createElement("div");
chatColumn.className = "chat-column";
appShell.appendChild(header);
appShell.appendChild(announcementBar.node);
appShell.appendChild(main);
main.appendChild(chatColumn);
// The Chat side's side-by-side Document Editor sits right beside the chat column;
// hidden on the Code side and whenever closed.
const docEditor = new DocEditor({
  onChange: (state) => {
    if (!active || active.side !== "chat") return;
    active.doc = state;
    if (active.persisted || state.content.trim()) schedulePersist(active);
  },
  onOpenChange: (open) => {
    if (active?.side === "chat") active.chat.setDocOpen(open);
  },
  onAskAi: (prompt, pending) => {
    if (!active || active.side !== "chat") {
      docEditor.setBusy(false);
      return;
    }
    const target = active;
    if (target.running) {
      docEditor.setBusy(false);
      showToast("Wait for the current reply to finish first");
      return;
    }
    target.pendingDocEdit = pending;
    const prefix = pending.mode === "selection" ? "Edit highlighted part" : "Revise document";
    const displayText = `${prefix}: ${pending.instruction}`;
    void submitPrompt(target, prompt, [], { displayText }).then((err) => {
      if (err) {
        if (target.pendingDocEdit === pending) target.pendingDocEdit = undefined;
        if (active === target) docEditor.setBusy(false);
      }
    });
  }
});
main.append(docEditor.grip, docEditor.node);

/** Settle a pending Document Editor AI edit when its Chat run ends. */
function finishPendingDocEdit(controller: ChatController, completed: boolean) {
  const pending = controller.pendingDocEdit;
  if (!pending) return;
  controller.pendingDocEdit = undefined;
  const isShown = active === controller && side === "chat";
  if (!completed) {
    if (isShown) docEditor.setBusy(false);
    return;
  }
  const reply = controller.chat.lastAnswerText();
  if (isShown) {
    if (docEditor.applyAiReply(reply, pending)) {
      controller.doc = docEditor.snapshot();
      void persistThread(controller);
    }
    return;
  }
  // Background chat: apply the update onto its saved DocState so it's ready when reopened.
  const parsed = extractDocUpdate(reply, pending.mode);
  if (!parsed || !parsed.updated.trim()) return;
  const current = controller.doc?.content ?? pending.baseContent;
  let nextContent: string | null = null;
  if (pending.mode === "selection" && parsed.kind === "selection") {
    const range =
      current === pending.baseContent
        ? pending.range
        : pending.selectedText
          ? (findSelectionRange(current, pending.selectedText) ?? undefined)
          : undefined;
    if (range) nextContent = spliceEdit(current, range, parsed.updated);
  } else {
    nextContent = parsed.updated;
  }
  if (nextContent !== null) {
    controller.doc = {
      title: controller.doc?.title || "Untitled document",
      content: nextContent,
      open: controller.doc?.open ?? true
    };
    void persistThread(controller);
  }
}
// The CLI panel sits beside the chat column: hidden in Chat, alone in CLI, beside it in Split.
main.appendChild(terminalPanel.node);
main.appendChild(devinPanel.node);
// Messages arrive and chats switch all the time: re-check the ↗ at most once a
// frame, whenever something in the chat column is added or removed.
let continueSyncQueued = false;
new MutationObserver(() => {
  if (continueSyncQueued) return;
  continueSyncQueued = true;
  requestAnimationFrame(() => {
    continueSyncQueued = false;
    syncContinueInCli();
  });
}).observe(chatColumn, { childList: true, subtree: true });
try {
  const saved = localStorage.getItem(VIEW_MODE_KEY);
  setViewMode(saved === "cli" || saved === "split" ? saved : "chat");
} catch {
  setViewMode("chat");
}
main.appendChild(workspace.node);
main.appendChild(previewPanel.node);
// Reading zoom for the conversation (- / + pill, Ctrl +/-/0, Ctrl+wheel).
installZoom(chatColumn);

sidebar = new Sidebar({
  onSideChange: (next) => void switchSide(next),
  // Opening any chat puts away an open group (groups.ts draws it over the column).
  onNewChat: () => {
    sidebar.groups.closeView();
    openNewChat();
  },
  onNewPrivateChat: () => {
    sidebar.groups.closeView();
    startNewThread({ ephemeral: true });
  },
  onSelectThread: (id) => {
    sidebar.groups.closeView();
    void loadThread(id);
  },
  onDeleteAllThreads: () => void deleteAllThreads(),
  // An open chat's own project wins: the sidebar's shortcuts pass the open project even for a split pane from another one.
  onThreadAction: (path, id, action) => {
    const open = controllers.get(id);
    void threadAction(open ? open.scope : path, id, action);
  },
  onRenameThreadIn: (path, id, title) => void renameThreadIn(path, id, title),
  onChatGroup: (intent) => void chatGroupAction(intent),
  onDeleteArchivedChats: (ids) => void deleteArchivedChats(ids),
  onAccountAction: (action) => accountAction(action),
  onOpenProjectBrowser: (mode) => void openProjectBrowser(mode),
  onOpenProject: (path) => void openProject(path),
  onNewChatIn: (path) => {
    sidebar.groups.closeView();
    void newChatIn(path);
  },
  onNewBridgeChatIn: (folder) => {
    sidebar.groups.closeView();
    void newBridgeChatIn(folder);
  },
  folderLabel: (path) => projectLabel(path),
  onOpenProjectThread: (path, id) => {
    sidebar.groups.closeView();
    void openProjectThread(path, id);
  },
  onLoadProjectThreads: (path) => api.listThreads(path),
  onSearchChats: (query, which) => api.searchThreads(null, query, which),
  onProjectAction: (action, info) => void runProjectAction(action, info),
  onRenameProject: (path, name) => void renameProject(path, name),
  onOpenSettings: () => settingsModal.open(),
  onOpenProviders: () => settingsPanel.open("providers"),
  onOpenSettingsWindow: () => settingsPanel.open(),
  onOpenUsage: () => settingsPanel.open("account"),
  onBoardDismiss: (id) => {
    doneChats.delete(id);
    syncSidebar();
  },
  onOpenInspector: (tab) => {
    // The panel opens first: the file tree is only built for a panel that is
    // actually on screen, and setTab is what triggers that load.
    workspace.node.classList.add("open");
    workspace.setTab(tab);
    inspectorToggle.classList.add("active");
  },
  showInspector: SHOW_INSPECTOR
});
// Whoever is already signed in shows on the account row right away.
sidebar.setAccount(accountFromSession(authSession));
sidebar.setWallet(walletFeatures);
main.prepend(sidebar.node);
sidebar.node.after(sidebar.grip);
sidebar.groups.attachView(chatColumn);
showSide();
// The usage tracker (and log in / log out) live in Settings → Account now; the
// sidebar keeps to workspaces and their sessions.

previewPanel.onSend = (request) => void submitSidePrompt(request);
// A design-mode request from the preview pane joins the chat that is on
// screen, exactly as if it had been typed there, screenshot and all. A busy
// chat queues it the way the composer does.
// A dev server the AI started is up: open it in the built-in browser by itself,
// but never over the Chat side, which has no panel.
void listen<{ url: string; session?: string }>("dev-server-url", ({ payload }) => {
  if (side === "code" && payload?.url) void previewPanel.openDevServer(payload.url, payload.session);
});
// The AI opened a phone (device_open, device/mod.rs): the Device tab shows it.
void listen<{ hostId: string; deviceId: string; session?: string }>("device-open", ({ payload }) => {
  if (side === "chat" || !payload?.deviceId) return;
  void previewPanel.openDevice(payload.hostId, payload.deviceId);
});
// Bridge: an agent asked to show a page (its `open_preview` tool, helper.rs).
void listen<{ sessionId: string; url: string }>("bridge-open-preview", ({ payload }) => {
  if (side !== "bridge" || !payload?.sessionId) return;
  if (controllers.get(payload.sessionId)?.side !== "bridge") return;
  void previewPanel.openBridgeUrl(payload.sessionId, payload.url);
});
// Bridge: the dev servers the agents start, checked every few seconds (the
// way T3 Code lists "Local servers"). One the chat on screen just started
// opens in the panel by itself, once.
const seenServers = new Set<string>();
let serversSeeded = false;
let pollingServers = false;
let lastLocalServers: Array<{ sessionId: string; port: number; url: string; process: string; pid: number }> = [];
function paintLocalServers() {
  previewPanel.setLocalServers(
    lastLocalServers.map((server) => ({
      url: server.url,
      port: server.port,
      process: server.process,
      chat: controllers.get(server.sessionId)?.title ?? "another chat",
      mine: server.sessionId === active?.id
    }))
  );
}
async function pollLocalServers() {
  if (document.hidden || pollingServers) return;
  const anyBridgeRunning = Array.from(controllers.values()).some((c) => c.side === "bridge" && c.running);
  if (side !== "bridge" && !anyBridgeRunning) return;
  pollingServers = true;
  try {
    const servers = await api.bridgeLocalServers().catch(() => null);
    if (!servers) return;
    lastLocalServers = servers;
    paintLocalServers();
    const currentKeys = new Set(servers.map((s) => `${s.sessionId}:${s.port}`));
    for (const key of Array.from(seenServers)) {
      if (!currentKeys.has(key)) seenServers.delete(key);
    }
    for (const server of servers) {
      const key = `${server.sessionId}:${server.port}`;
      if (seenServers.has(key)) continue;
      seenServers.add(key);
      const visible =
        side === "bridge" && (server.sessionId === active?.id || splitIds.includes(server.sessionId));
      // A panel the user closed stays closed; the server waits in the list.
      if (serversSeeded && visible && !previewPanel.closedByUser) void previewPanel.openBridgeUrl(server.sessionId, server.url, true);
    }
    serversSeeded = true;
  } finally {
    pollingServers = false;
  }
}
window.setInterval(() => void pollLocalServers(), 3000);
previewPanel.onDesignRequest = async (request) => {
  // On Bridge a request from the pane goes to the agent of the chat on screen.
  if (side === "bridge") {
    if (active?.side !== "bridge") return false;
    const controller = active;
    if (controller.running) {
      controller.queue.push({ id: crypto.randomUUID(), text: request.prompt, attachments: request.attachments });
      controller.chat.setQueue(controller.queue);
      return true;
    }
    void submitPrompt(controller, request.prompt, request.attachments);
    return true;
  }
  // The pane is the Code side's: its requests never join a Chat chat.
  const controller = await codeChat();
  if (!controller) return false;
  if (controller.running) {
    controller.queue.push({
      id: crypto.randomUUID(),
      text: request.prompt,
      attachments: request.attachments
    });
    controller.chat.setQueue(controller.queue);
    return true;
  }
  void submitPrompt(controller, request.prompt, request.attachments);
  return true;
};
// Side chats and the browser pane pass their own session id; an empty id
// means "stop everything", which is what the pane's Stop button is for.
previewPanel.onStop = (sessionId) =>
  api.stopAgent(sessionId || undefined).catch(() => {});
previewPanel.onOpenExternal = (url) => {
  api.openExternal(url).catch((error) => workspace.appendConsole("stderr", String(error)));
};

async function refreshAfterSettings() {
  const previous = settings;
  settings = await api.getSettings();
  applyTheme(settings.theme ?? "light");
  modePicker.setSelection(active ? modeOf(active) : settings.agentMode ?? "none");
  modePicker.setApproval(settings.approval);
  syncTranscriptMode(settings.agentMode ?? "none");
  syncEffortLevel();
  modelPicker.setEffort(
    active && active.side !== "chat"
      ? codeEffortFor(active.provider, active.model)
      : codeEffortFor(settings.provider, settings.model)
  );
  modelPicker.setFast(settings.fastMode ?? false);
  // The modal edits the app-wide default. When the model actually changed, the
  // chat on screen adopts it too; theme or plan edits leave it alone.
  const modelChanged =
    !previous ||
    previous.provider !== settings.provider ||
    previous.model !== settings.model;
  // The default is the Code side's: a Chat-side chat keeps its own name.
  const codeActive = active?.side === "code" ? active : null;
  if (modelChanged && codeActive) {
    codeActive.provider = settings.provider;
    codeActive.model = settings.model;
    codeActive.chat.setActiveModel(settings.provider, settings.model);
    void persistThread(codeActive);
  }
  const provider = codeActive?.provider ?? settings.provider;
  const model = codeActive?.model ?? settings.model;
  modelPicker.setSelection({ provider, model });
  previewPanel.setModel(provider, model);
  updateProjectContext();
}

/**
 * How many of the newest user images are re-sent with the conversation. Each
 * one adds a base64 data URL to every request, so this is deliberately small.
 */
const HISTORY_IMAGE_LIMIT = 2;

const INLINE_IMAGE_LIMIT = 3_000_000;

/**
 * Auto-compact arms once the history a send carries passes this many tokens:
 * the next message folds everything older into a summary before running. The
 * house names advertise 1M windows, and waiting for most of that meant every
 * message re-sent a huge history long before compaction ever came; a fixed
 * budget keeps long chats cheap.
 */
const COMPACT_BUDGET_TOKENS = 150_000;
/**
 * A model whose window the app does not know - a custom provider's, most often
 * a router that picks among models of its own - folds here. Such routers send
 * long prompts to models with 128K windows or less, and they answered a 150K
 * history (plus the instructions and tools, some 27K more) with an error
 * before any reply.
 */
const COMPACT_UNKNOWN_WINDOW_TOKENS = 60_000;
/** A smaller window compacts at this share of it, leaving room for the run. */
const COMPACT_WINDOW_SHARE = 0.5;
/** After a compaction that did not happen, wait for this much more history. */
const COMPACT_RETRY_GROWTH = 1.25;
/** Roughly what one re-sent picture costs, in tokens. */
const HISTORY_IMAGE_TOKENS = 1_500;

/** The tokens a history will take, estimated from its characters and pictures. */
function historyTokens(history: any[]): number {
  let chars = 0;
  let images = 0;
  for (const message of history) {
    chars += String(message.content ?? "").length;
    images += message.images?.length ?? 0;
  }
  return Math.ceil(chars / 3.5) + images * HISTORY_IMAGE_TOKENS;
}

/**
 * A reopened chat's meters. One saved before they existed has no context
 * reading, so its history's size stands in until the next call reports.
 */
function restoreTokenMeter(controller: ChatController, saved: TokenMeterState | undefined) {
  controller.chat.restoreTokenMeter(saved, controller.model);
  if (!saved?.context) controller.chat.estimateContext(historyTokens(currentMessagesForHistory(controller)));
}

/** The history size at which a chat on `model` compacts. */
function compactBudget(model: string): number {
  // A name listed at 100K (Haiku 5.5, since Nov 15, 2026) folds at half of
  // it, 50K, like any small window.
  const window = contextWindowTokens(model);
  if (window <= 0) return COMPACT_UNKNOWN_WINDOW_TOKENS;
  return Math.min(COMPACT_BUDGET_TOKENS, Math.floor(window * COMPACT_WINDOW_SHARE));
}

/** The most steps one reply's work log lists before summing up the rest. */
const WORK_LOG_STEPS = 24;

/** What a step was aimed at, in a few words: its file, command, address or search. */
function stepTarget(args: any): string {
  if (!args || typeof args !== "object") return "";
  if (args.from && args.to) return `${args.from} -> ${args.to}`;
  const value = args.path ?? args.command ?? args.url ?? args.pattern ?? args.query ?? args.description ?? "";
  const text = String(value).replace(/\s+/g, " ").trim();
  return text.length > 90 ? `${text.slice(0, 90)}...` : text;
}

/**
 * What a reply did, as the model reads it on later turns: one line per tool
 * step - what it touched and how it went. Without it the model only remembers
 * its own words, so it re-reads files it wrote and loses track of what it ran.
 */
function workLog(message: ChatMessageView): string {
  const steps: ToolSegment[] = [];
  const subagents: string[] = [];
  // The checklist as the run left it, so a "continue" picks up the open steps.
  const plan: string[] = [];
  for (const segment of message.segments ?? []) {
    if (segment.kind === "plan") {
      const finished = segment.items.filter((item) => item.status === "done" || item.status === "skipped").length;
      const marks = { done: "[x]", skipped: "[skipped]", in_progress: "[ ]", pending: "[ ]" } as const;
      plan.splice(
        0,
        plan.length,
        `- plan (${finished} of ${segment.items.length} done): ${segment.items
          .map((item) => `${marks[item.status]} ${item.text.slice(0, 120)}`)
          .join("; ")}`
      );
    } else if (segment.kind === "tool") steps.push(segment);
    else if (segment.kind === "group") steps.push(...segment.items);
    else if (segment.kind === "subagent") {
      subagents.push(`- helper "${segment.description.slice(0, 80)}": ${segment.status === "error" ? "failed" : "done"}${segment.summary ? ` - ${segment.summary.slice(0, 160)}` : ""}`);
    }
  }
  const lines = steps
    .filter((step) => step.depth === 0 && step.name !== "done")
    .map((step) => {
      const target = stepTarget(step.args);
      const outcome = step.status === "error" ? "FAILED" : step.status === "running" ? "stopped" : "ok";
      const summary = step.summary ? ` - ${step.summary.replace(/\s+/g, " ").slice(0, 140)}` : "";
      return `- ${step.name}${target ? ` ${target}` : ""} (${outcome})${summary}`;
    });
  const shown = lines.slice(-WORK_LOG_STEPS);
  const skipped = lines.length - shown.length;
  const all = [...plan, ...(skipped > 0 ? [`- ...${skipped} earlier steps`] : []), ...shown, ...subagents];
  const ended =
    message.endState?.kind === "stopped"
      ? "\n(The user stopped this run before it finished.)"
      : message.endState?.kind === "failed"
        ? "\n(This run ended on an error.)"
        : message.endState?.kind === "partial"
          ? "\n(This run stopped at its step limit before finishing - the listed plan steps are still open.)"
          : message.endState?.kind === "limit"
            ? "\n(This run stopped at the usage limit.)"
          : message.endState?.kind === "full"
            ? "\n(This run stopped: the free model was at full capacity.)"
          : message.endState?.kind === "free"
            ? "\n(This run stopped: free Haiku 5.5 could not take it.)"
            : "";
  if (all.length === 0) return ended.trim();
  return `[Work done in this turn]\n${all.join("\n")}${ended}`;
}

function currentMessagesForHistory(controller: ChatController): any[] {
  const snapshot = controller.chat.messagesSnapshot();
  const messages = snapshot
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({
      role: m.role,
      // A reply carries what it did along with what it said, so the next turn
      // knows which files it wrote and what its commands showed.
      content:
        m.role === "assistant"
          ? [withoutAppNotes(m.text ?? "").trim(), workLog(m)].filter(Boolean).join("\n\n")
          : m.text || "(empty message)",
      images: null as string[] | null,
      tool_call_id: null,
      tool_name: null,
      tool_calls: null
    }))
    // A reply that said and did nothing is no turn at all: the reply a send has
    // just opened, or one an older version left behind at a compaction. Sent,
    // it read to the model as a failed "(no reply)" answer.
    .filter((m) => m.role !== "assistant" || m.content !== "");
  // Older images stay visible in the transcript but leave the context, so a
  // long conversation does not re-upload every screenshot on every turn.
  const recent: string[][] = [];
  for (const message of snapshot) {
    if (message.role !== "user") continue;
    const urls = (message.attachments ?? [])
      .filter(
        (item) =>
          item.kind === "image" &&
          item.previewDataUrl &&
          item.size <= INLINE_IMAGE_LIMIT
      )
      .map((item) => item.previewDataUrl as string);
    if (urls.length > 0) recent.push(urls);
  }
  const keep = recent.slice(-HISTORY_IMAGE_LIMIT);
  let cursor = messages.length - 1;
  for (let index = keep.length - 1; index >= 0; index -= 1) {
    while (cursor >= 0 && messages[cursor].role !== "user") cursor -= 1;
    if (cursor < 0) break;
    messages[cursor].images = keep[index];
    cursor -= 1;
  }
  // A goal's own turns add no user line, so two replies can sit side by side;
  // some providers refuse that, so the turn's cue stands between them.
  const paired = messages.flatMap((message, index) =>
    index > 0 && message.role === "assistant" && messages[index - 1].role === "assistant"
      ? [{ ...message, role: "user", content: "Continue.", tool_calls: null }, message]
      : [message]
  );
  return withCompaction(controller, paired);
}

/**
 * The stored summary stands in for everything before the compaction boundary;
 * only the messages after it go out verbatim.
 */
function withCompaction(controller: ChatController, messages: any[]): any[] {
  const compact = controller.compact;
  if (!compact || compact.dropCount <= 0) return messages;
  return [
    {
      role: "user",
      content: `[Auto-compacted] The earlier conversation was compacted to free the context window. Summary:\n\n${compact.summary}`,
      images: null,
      tool_call_id: null,
      tool_name: null,
      tool_calls: null
    },
    ...messages.slice(compact.dropCount)
  ];
}

function notifyError(message: string) {
  workspace.appendConsole("stderr", message);
  const controller = active;
  if (!controller) return;
  controller.chat.addUser(message);
  controller.chat.addAssistant();
  controller.chat.handleEvent({
    kind: "error",
    session_id: controller.id,
    message
  } as AgentEvent);
}

/** The chats that are mid-run right now, for the sidebar's live dot. */
function runningIds(): Set<string> {
  const ids = new Set<string>();
  for (const controller of controllers.values()) {
    if (controller.running) ids.add(controller.id);
  }
  return ids;
}

function anyRunning(): boolean {
  for (const controller of controllers.values()) {
    if (controller.running) return true;
  }
  return false;
}

/** Projects with a chat still working ("" for chats without a project). */
function runningScopes(): Set<string> {
  const scopes = new Set<string>();
  for (const controller of controllers.values()) {
    if (controller.running && controller.side === "code") scopes.add(controller.scope ?? "");
  }
  return scopes;
}

/**
 * The status board's "Done": chats whose run ended while another chat was on
 * screen, newest first. Opening one (or its ×) clears it. Kept for this run of
 * the app only.
 */
const doneChats = new Map<string, { title: string; scope: string | null; side: Side; at: number }>();
const BOARD_DONE_SHOWN = 3;
/** The chats running at the last sync, to notice the ones that just ended. */
let lastRunning = new Set<string>();
/** When each running chat was first seen running, for the board's timers. */
const runSince = new Map<string, number>();

function syncSidebar() {
  const running = runningIds();
  const waiting = waitingSessions();
  const approving = approvalSessions();
  // Code and Bridge each have a status board of their own chats; the Chat side has none.
  // It is drawn from the app's own run state only: nothing extra is sent to any provider.
  for (const id of lastRunning) {
    const controller = controllers.get(id);
    if (running.has(id) || !controller || id === active?.id || controller.side === "chat") continue;
    doneChats.set(id, { title: controller.title, scope: controller.scope, side: controller.side, at: Date.now() });
  }
  lastRunning = running;
  for (const id of runSince.keys()) if (!running.has(id)) runSince.delete(id);
  for (const id of running) if (!runSince.has(id)) runSince.set(id, Date.now());
  if (active) doneChats.delete(active.id);

  const board: BoardItem[] = [];
  for (const controller of controllers.values()) {
    if (controller.side !== side || side === "chat") continue;
    const title = controller.title || "New chat";
    const item = { id: controller.id, title, scope: controller.scope };
    if (approving.has(controller.id)) board.push({ ...item, state: "approve" });
    else if (waiting.has(controller.id)) board.push({ ...item, state: "answer" });
    else if (controller.running) board.push({ ...item, state: "working", since: runSince.get(controller.id) });
    if (controller.running) doneChats.delete(controller.id);
  }
  const done = Array.from(doneChats.entries())
    .filter(([, chat]) => chat.side === side)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, BOARD_DONE_SHOWN);
  for (const [id, chat] of done) board.push({ id, title: chat.title || "New chat", scope: chat.scope, state: "done" });

  // A chat waiting for an OK wears the same amber dot as one waiting for an answer.
  sidebar.setThreads(sidebarList(), active?.id ?? null, running, new Set([...waiting, ...approving]));
  sidebar.setRunningScopes(runningScopes());
  sidebar.setBoard(board);
  syncPaneTitles();
}

/**
 * Build the chat view and its callbacks. Every callback closes over its own
 * controller, so a background chat routes its sends, stops, and queue edits to
 * itself no matter which chat is on screen.
 */
function createController(
  init: {
    id?: string;
    title?: string;
    updatedMs?: number;
    provider?: string;
    model?: string;
    persisted?: boolean;
    compact?: { dropCount: number; summary: string; atMs: number };
    /** The persistent objective the chat was saved with. */
    goal?: GoalView;
    /** The project scope to store under; defaults to the open project. */
    scope?: string | null;
    /** The side the chat lives on; Code unless said. */
    side?: Side;
    /** A saved Chat-side chat that already read a file on this PC. */
    readLocal?: boolean;
    /** Temporary private chat: never saved or stored in AI memory. */
    ephemeral?: boolean;
    /** A saved Chat-side Document Editor state. */
    doc?: DocState;
    /** A saved Bridge chat's agent, that agent's session id, and its model pick. */
    bridgeAgent?: string;
    bridgeSession?: string | null;
    bridgeSessionAgent?: string;
    bridgeSelection?: BridgeSelection;
    bridgeCopy?: string;
    bridgeCopyWanted?: boolean;
    bridgeMoved?: boolean;
  } = {}
): ChatController {
  const chatSide = init.side === "chat";
  const bridgeSide = init.side === "bridge";
  const ephemeral = chatSide && init.ephemeral === true;
  // The Chat side's composer has no commands, templates or modes, and its
  // empty chat is the leafy name with Chuelo over one line (syncChatEmpty
  // puts the plan lock there instead).
  const chat = new Chat(
    // A debug build (the owner's test copy) opens every side's thinking, to
    // read how a house name thinks; released builds keep it shut.
    chatSide
      ? { acceptDrops: true, welcomeText: CHAT_EMPTY_LINE, showThoughts: import.meta.env.DEV }
      : bridgeSide
        ? { acceptDrops: true, welcomeText: BRIDGE_EMPTY_LINE, welcomeHero: bridgeWelcomeMarks, showThoughts: true, notesStandOut: true }
        : { acceptDrops: true, commands: true, templates: true, showThoughts: import.meta.env.DEV }
  );
  if (chatSide) chat.setChatSide(true);
  if (bridgeSide) chat.setBridgeSide(true);
  if (ephemeral) chat.setEphemeral(true);
  chat.setSkillCommands(skillCommands);
  chat.setCustomCommands(mods.commands);
  chat.setBoostCommand(walletFeatures.boosts);
  chat.setAuthGate(!signedIn);
  chat.setTrialGate(!bridgeSide && planGateOn(), !bridgeSide && planGateOn() && freeHaiku?.enabled === true);
  // The mode is known before any transcript is restored, so an Ultra, Fast or
  // Agentic chat restores with its activity trail on screen instead of folding
  // it away, and settles into the shape its view keeps.
  const startMode = chatSide || bridgeSide ? "none" : settings?.agentMode ?? "none";
  chat.setUltra(startMode === "ultra");
  chat.setFast(startMode === "fast");
  chat.setAgentic(startMode === "agentic");
  // A restored chat or a saved default may still hold the house name under a
  // row it was once picked from; the run, the ladder and the marks all read the
  // house pair, so the name keeps meaning one model. A Chat-side chat is on one
  // of the Chat side's two names, whatever it was saved with.
  const housePick = chatSide
    ? { provider: HOUSE_PROVIDER, model: CHAT_MODELS.includes(init.model ?? "") ? init.model! : chatModelPick }
    : houseModelPick({
        provider: init.provider ?? settings?.provider ?? "",
        model: init.model ?? settings?.model ?? ""
      });
  const initialBridgeAgent = bridgeSide ? (init.bridgeAgent ?? pickAgent(bridgeAgents, loadBridgeAgent(localStore()))?.id) : undefined;
  const controller: ChatController = {
    id: init.id ?? crypto.randomUUID(),
    title: init.title ?? "New chat",
    updatedMs: init.updatedMs ?? Date.now(),
    provider: housePick.provider,
    model: housePick.model,
    // Only a missing scope means "the open project": null is a chat that
    // belongs to no project, and must stay one when the phone opens it. A
    // Chat-side chat never has one.
    scope: chatSide ? null : init.scope === undefined ? project : init.scope,
    side: chatSide ? "chat" : bridgeSide ? "bridge" : "code",
    readLocal: chatSide && init.readLocal === true,
    ...(bridgeSide
      ? {
          bridgeAgent: initialBridgeAgent,
          bridgeSession: init.bridgeSession ?? null,
          bridgeSessionAgent: init.bridgeSessionAgent,
          bridgeSelection:
            init.bridgeSelection ??
            (initialBridgeAgent ? loadBridgeSelectionFor(localStore(), initialBridgeAgent) : loadBridgeSelection(localStore())),
          bridgeCopy: init.bridgeCopy,
          bridgeCopyWanted: init.bridgeCopyWanted,
          bridgeMoved: init.bridgeMoved === true
        }
      : {}),
    ...(ephemeral ? { ephemeral: true } : {}),
    doc: chatSide ? init.doc : undefined,
    chat,
    running: false,
    queue: [],
    persistTimer: undefined,
    persisted: init.persisted ?? false,
    goalArmed: false,
    goalContinues: 0
  };
  // Every surface that can start work from this chat needs to know the model
  // it runs: the transcript uses it for the house model's own sheen.
  chat.setActiveModel(controller.provider, controller.model);
  // Pictures in a reply are read from this chat's own project folder (or its Separate copy).
  chat.setProjectFolder(() => controller.bridgeCopy ?? controller.scope);
  // A picture's small copy for the phone came after the last save: send the phone
  // its copy again, untouched on disk and with the chat's own time, so a chat
  // with old pictures does not jump to the top of either list.
  chat.onPhoneThumb = () => {
    if (!publishesToPhone(controller.side, controller.ephemeral) || !controller.persisted) return;
    remotePublishThread(
      controller.side === "code" ? controller.scope : phoneScope(controller),
      { ...storedThreadFor(controller), updatedMs: controller.updatedMs },
      chat.attachmentPreviews()
    );
  };
  chat.setEffort(
    controller.side === "chat"
      ? chatEffortFor(controller.model)
      : codeEffortFor(controller.provider, controller.model)
  );
  chat.setFusion(settings?.fusion ?? false);
  if (bridgeSide) mountCopyChip(controller);
  // The context ring shows from the start, measured against this model.
  chat.setContextLimit(controller.model);
  if (init.compact) controller.compact = init.compact;
  // A goal that was already achieved is history: reopening the chat starts
  // without its Done bar, ready for the next objective.
  // Goal mode is off by default: a saved chat's unfinished goal comes back
  // paused, so opening the chat never starts automatic turns. Resume on the
  // goal bar carries it on when the person wants that.
  if (init.goal && init.goal.status !== "done") controller.goal = { ...init.goal, status: "paused" };
  chat.onSend = (text, attachments, profile, research, citationStyle) => {
    // Talking to the AI hands it the pane back. A pause can outlive the pane
    // that showed its Resume control, and this is then the only way back.
    previewPanel.resumeControl();
    // A finished goal must never frame the next request: it clears first.
    if (controller.goal?.status === "done") closeGoal(controller);
    // /boost opens the shop card right here, on either side; it never reaches
    // the model, and attachments sent with it are not passed on.
    const boostWords = walletFeatures.boosts ? boostCommandWords(text) : null;
    if (boostWords !== null) {
      openBoostShop(controller, { query: boostWords });
      return;
    }
    // The Chat side has no commands: "/goal" or "/swarm" there is just words.
    const code = controller.side === "code";
    // "/goal <objective>" is the composer's one command: it sets the chat's
    // persistent objective and never travels to the model as a message.
    // Attachments ride along with the objective.
    const goalText = code ? goalCommandText(text) : null;
    if (goalText !== null && (goalText !== "" || attachments.length === 0)) {
      applyGoal(controller, goalText, attachments);
      return;
    }
    // The composer's other commands act on the app, not the model; a few
    // hand back the prompt to send instead (see appCommand). /swarm is read
    // with files attached too, and its mark travels with this message only.
    const swarm = code && isSwarmCommand(text);
    if (code && (attachments.length === 0 || swarm)) {
      const command = appCommand(controller, text);
      if (command === null) return;
      text = command;
    }
    // One of the user's own commands sends its saved prompt.
    if (code) text = expandCustomCommand(text);
    // While the goal bar is armed, the next message is the objective itself
    // and the work starts with it, exactly as if it had been typed after
    // /goal. Attachments ride along untouched.
    if (code && controller.goalArmed) {
      applyGoal(controller, text, attachments);
      return;
    }
    if (controller.running) {
      // Queue it rather than sending it: it shows up in the pending list and
      // joins the transcript only once it actually runs.
      controller.queue.push({
        id: crypto.randomUUID(),
        text,
        attachments,
        ...(swarm ? { swarm } : {}),
        ...(research ? { research, ...(citationStyle ? { citationStyle } : {}) } : {})
      });
      chat.setQueue(controller.queue);
      return;
    }
    void submitPrompt(controller, text, attachments, { profile, swarm, research, citationStyle });
  };
  chat.onTemplate = (id) => startFromTemplate(id);
  chat.onOpenDoc = (text) => {
    if (controller.side !== "chat") return;
    if (active !== controller) showController(controller);
    docEditor.openWith(text);
  };
  chat.onToggleDoc = () => {
    if (controller.side !== "chat") return;
    if (active !== controller) showController(controller);
    docEditor.toggle(controller.chat.lastAnswerText());
  };
  chat.onExitPrivate = () => exitPrivateChat(controller);
  chat.onMoveToCode = (text) => void moveChatToCode(controller.title, text);
  chat.onStop = () => {
    controller.bridgeSendCancelled = true;
    controller.sendSeq = (controller.sendSeq ?? 0) + 1;
    controller.starting = false;
    noteStopPressed(controller.id);
    // A Stop that finds no run to stop (its closing event was lost, say in a
    // window reload) must not leave the button on "Stopping..." for good.
    runGuard.stopPressed(controller.id);
    return api.stopAgent(controller.id).catch(() => {});
  };
  // Pending-queue actions. Reordering decides which message runs next; the
  // list the panel hands back is already in the intended order.
  chat.onQueueReorder = (ids) => {
    const byId = new Map(controller.queue.map((item) => [item.id, item]));
    controller.queue = ids
      .map((id) => byId.get(id))
      .filter((item): item is QueuedMessage => Boolean(item));
    chat.setQueue(controller.queue);
  };
  chat.onQueuePromote = (id) => {
    const item = controller.queue.find((queued) => queued.id === id);
    if (!item) return;
    controller.queue = [item, ...controller.queue.filter((queued) => queued.id !== id)];
    chat.setQueue(controller.queue);
  };
  chat.onQueueRemove = (id) => {
    controller.queue = controller.queue.filter((item) => item.id !== id);
    chat.setQueue(controller.queue);
  };
  // A queued message is only text until its run starts, so a typo fixed here is
  // fixed in the message that actually gets sent.
  chat.onQueueEdit = (id, text) => {
    const item = controller.queue.find((queued) => queued.id === id);
    if (!item) return;
    item.text = text;
    chat.setQueue(controller.queue);
  };
  // The goal bar's controls. Pause stops the automatic turns, resume starts
  // them again with a fresh budget, and clear forgets the objective entirely.
  chat.onGoalAction = (action) => {
    if (controller.side === "bridge") return;
    const goal = controller.goal;
    if (!goal) {
      // Clear on an armed bar is the reader declining the invitation.
      if (action === "clear" && controller.goalArmed) {
        controller.goalArmed = false;
        controller.chat.setGoalArmed(false);
      }
      return;
    }
    if (action === "clear") {
      closeGoal(controller);
      showToast("Goal cleared");
      return;
    }
    if (action === "pause") goal.status = "paused";
    else {
      goal.status = "active";
      controller.goalContinues = 0;
    }
    controller.chat.setGoal(controller.goal ?? null);
    controller.chat.setGoalArmed(controller.goalArmed);
    void persistThread(controller);
    if (action === "pause") showToast("Goal paused - Resume when it should carry on");
    // Resume carries the work on now; an idle chat would otherwise wait for a
    // message the person has no reason to type.
    else if (!controller.running && controller.queue.length === 0) {
      controller.queue.push({
        id: crypto.randomUUID(),
        text: GOAL_CONTINUE_PROMPT,
        attachments: [],
        quiet: true
      });
      void drainQueue(controller);
    }
  };
  // Send hands one pending message to the run that is already working instead
  // of waiting for it to end. This is steering, not stopping: the message joins
  // at the model's next step, and nothing the run has done is rolled back.
  chat.onQueueSend = (id) => void steerQueued(controller, id);
  chat.onPictureEdited = () => void persistThread(controller);
  chat.setGoal(controller.goal ?? null);
  // Goal mode is off by default: a new chat starts as a plain chat, in every
  // mode. /goal turns a message into a goal when the person wants one.
  if (chatSide) syncChatEmpty(controller);
  controllers.set(controller.id, controller);
  return controller;
}

/** Stop and wipe a temporary private chat from memory before opening a normal chat. */
function exitPrivateChat(controller: ChatController) {
  readAloud.stop();
  cancelScheduledPersist(controller);
  controller.sendSeq = (controller.sendSeq ?? 0) + 1;
  controller.starting = false;
  if (controller.running) void api.stopAgent(controller.id).catch(() => {});
  doneChats.delete(controller.id);
  controllers.delete(controller.id);
  controller.chat.dispose();
  controller.chat.node.remove();
  if (active === controller) active = null;
  startNewThread();
}

/** Put a chat on screen and point the pickers at it. */
function showController(controller: ChatController) {
  const switching = Boolean(active && active !== controller);
  if (switching && compareAgent !== null) {
    compareAgent = null;
  }
  // A chat always opens on its own side (a notification, a recovery).
  enterSide(controller.side);
  if (splitTree && active) {
    // While split, a session opened from the sidebar takes the focused pane's place.
    if (!splitIds.includes(controller.id)) {
      const focused = active.id;
      splitTree = mapSplitLeaf(splitTree, focused, () => ({ id: controller.id }));
      layoutSplit();
    }
    focusPane(controller);
  } else {
    if (active && active !== controller) {
      readAloud.stop();
      // A detached node has no layout, and the transcript's scroll offset goes
      // with it: stash it now so switching back does not rewind the reader.
      active.chat.saveScroll();
      active.chat.node.remove();
      // A nudge anchored to the old composer goes with it; drop our reference.
      hideSplitNudge();
    }
    active = controller;
    if (!controller.ephemeral) lastOpen[controller.side] = controller.id;
    chatColumn.appendChild(controller.chat.node);
    takeControls(controller);
    // The queue panel is in place, so the transcript has its final height for
    // the stashed offset to land on.
    controller.chat.resumeScroll();
    syncSidebar();
  }
  // A chat that was waiting on a question shows that question the moment it is
  // opened: the caret belongs on the card the run is blocked on, not in the
  // composer underneath it.
  const asking = controller.chat.node.querySelector<HTMLElement>(".ask-card");
  if (asking) {
    asking
      .querySelector<HTMLElement>(".ask-option, .ask-input, .ask-editor, .btn.primary")
      ?.focus();
  } else {
    controller.chat.focusInput();
  }
}

/** Hand the chat on screen (the focused pane, when split) the pickers, the preview pane and its own state. */
function takeControls(controller: ChatController) {
  if (controller.side === "chat") {
    // The Chat side's composer holds its own menu and neither Code picker:
    // they stay in the Code chat they were last in, off screen.
    controller.chat.mountControls(chatModelMenu.node);
    controller.chat.mountStatus(usageButton());
    controller.chat.mountStatus(chatConnectorsMenu.node);
    void chatConnectorsMenu.refresh();
    chatModelMenu.set(controller.model, chatLock);
    chatModelMenu.setEffort(chatEffortFor(controller.model));
    previewPanel.setViewedSession(controller.id);
    controller.chat.setQueue(controller.queue);
    controller.chat.setRunning(controller.running);
    docEditor.load(controller.doc);
    docEditor.setSideVisible(side === "chat");
    docEditor.setBusy(Boolean(controller.running && controller.pendingDocEdit));
    controller.chat.setDocOpen(docEditor.isOpen());
    return;
  }
  docEditor.setSideVisible(false);
  if (controller.side === "bridge") {
    // The Bridge composer holds the agent pill and the approval level; the
    // model menu stays in the Code chat it was last in, off screen.
    bridgePicker.close();
    controller.chat.mountControls(bridgePicker.node);
    controller.chat.mountControls(modePicker.node);
    controller.chat.mountControls(usageButton());
    modePicker.setOnly([]);
    paintBridgePicker();
    paintLocalServers();
    const agent = bridgeAgentOf(controller);
    if (agent) void loadBridgeModels(agent.id);
    previewPanel.setViewedSession(controller.id);
    workspace.onProjectChanged();
    controller.chat.setQueue(controller.queue);
    controller.chat.setRunning(controller.running);
    return;
  }
  // One set of picker nodes moves between composers, so two chats can never
  // show two different selections at once - and they must move back every
  // time a chat is shown again, because the last chat shown took them.
  controller.chat.mountControls(modelPicker.node);
  controller.chat.mountControls(modePicker.node);
  modePicker.setOnly(null);
  controller.chat.mountStatus(usageButton());
  controller.chat.mountStatus(connectorsMenu.node);
  void connectorsMenu.refresh();
  modelPicker.setSelection({ provider: controller.provider, model: controller.model });
  modelPicker.setEffort(codeEffortFor(controller.provider, controller.model));
  modelPicker.setFast(settings?.fastMode ?? false);
  const mode = modeOf(controller);
  modePicker.setSelection(mode);
  controller.chat.setUltra(mode === "ultra");
  controller.chat.setFast(mode === "fast");
  controller.chat.setAgentic(mode === "agentic");
  controller.chat.setActiveModel(controller.provider, controller.model);
  controller.chat.setEffort(codeEffortFor(controller.provider, controller.model));
  controller.chat.setFusion(settings?.fusion ?? false);
  previewPanel.setModel(controller.provider, controller.model);
  // The pane surfaces only for the chat on screen; every other session's
  // browser work stays in its own off-screen tab.
  previewPanel.setViewedSession(controller.id);
  workspace.onChatChanged();
  controller.chat.setQueue(controller.queue);
  controller.chat.setGoal(controller.goal ?? null);
  controller.chat.setRunning(controller.running);
}

/** An untouched new chat is worth nothing once another one is shown. */
function discardEmptyDrafts(keepId: string) {
  for (const [id, controller] of controllers) {
    if (id === keepId || controller.persisted || controller.running || splitIds.includes(id)) continue;
    if (controller.queue.length > 0) continue;
    if (controller.chat.snapshotForStorage().length > 0) continue;
    // Typed but not sent: kept, so "New chat" brings the words back.
    if (controller.chat.hasDraft()) continue;
    controller.chat.dispose();
    controller.chat.node.remove();
    controllers.delete(id);
  }
}

/** Where a limit notice's "Upgrade plan" button sends the client. */
const PLANS_URL = "https://hormachuelos.vercel.app/#pricing";

/**
 * The Pro offer a trial account is shown: checkout with Pro already picked.
 * The price and the allowances are the dashboard's (plan_catalog and
 * plan_weekly_tokens); keep these words in step if either changes.
 */
const PLAN_OFFER_URL = "https://hormachuelos.com/pay.html?plan=pro";
const PLAN_OFFER_PRICE = "₱560";
const PLAN_OFFER_ACTION = `Get Pro - ${PLAN_OFFER_PRICE}`;

/** Where the one-time welcome offer remembers it was shown, per trial. */
const PLAN_OFFER_KEY = "horma.planWelcome";

/**
 * A new trial account meets Pro once, right after signing in: what the trial
 * gives, and what ₱560 adds. Remembered per trial (its end date), so it never
 * repeats for the same account and never shows to a paying one.
 */
function offerPlanWelcome(tries = 0) {
  if (!signedIn || accountPlan !== "trial" || trialExpired() || !trialEndsAt || side === "bridge") return;
  // At start-up the account can land before a chat is open: wait for one.
  if (!active || active.side === "bridge") {
    if (tries < 10) window.setTimeout(() => offerPlanWelcome(tries + 1), 1000);
    return;
  }
  try {
    if (localStorage.getItem(PLAN_OFFER_KEY) === trialEndsAt) return;
    localStorage.setItem(PLAN_OFFER_KEY, trialEndsAt);
  } catch {
    return;
  }
  const ends = trialEndLabel();
  const notice = active.chat.addNotice({
    kind: "limit",
    title: "Welcome - your free trial is on",
    lines: [
      ends
        ? `Your trial gives you 70M tokens a week, free until ${ends}.`
        : "Your trial gives you 70M tokens a week, free for a month.",
      `Want more room to build? Pro is ${PLAN_OFFER_PRICE} a month: 840M tokens a week (twelve times the trial's), every model, computer use and every feature.`
    ],
    actionLabel: PLAN_OFFER_ACTION
  });
  notice.querySelector(".line-action")?.addEventListener("click", () => {
    void api.openExternal(PLAN_OFFER_URL);
  });
}

/** One spent window: what it is called, and when it comes back. */
interface LimitHit {
  label: string;
  resetsAt: number | null;
  /** The 5-hour window comes back within hours, so its line reads as a time. */
  clock: boolean;
}

/** Every plan window with nothing left to spend - the 5-hour cap is one when
 *  the account has it switched on, and the week always is. */
function limitHits(summary: UsageSummary): LimitHit[] {
  const hits: LimitHit[] = [];
  const spent = (label: string, window: UsageWindow, clock: boolean) => {
    if (window.limit > 0 && window.remainingPct <= 0) {
      hits.push({ label, resetsAt: window.resetsAt, clock });
    }
  };
  // A 5-hour window held back by the week is empty because the week is: the
  // week's line says so, with the time its usage really comes back.
  if (!summary.fiveHour.heldBy) spent("5-hour window", summary.fiveHour, true);
  spent(
    accountWindow === "month" ? "monthly window" : accountWindow === "day" ? "daily limit" : "weekly window",
    summary.weekly,
    accountWindow === "day"
  );
  return hits;
}

const SUGGEST_MODELS = ["gpt-6-luna", "mimo-v2.6-flash"];

/** The model a suggestion is written by: the first cheap name this account
 *  can reach, else the chat's own (which it is plainly allowed to use). An
 *  empty grant list means every name. */
function suggestionModel(controller: ChatController): string {
  const granted = accessModels && accessModels.length > 0 ? accessModels : null;
  return SUGGEST_MODELS.find((model) => !granted || granted.includes(model)) ?? controller.model;
}

/** Whether the plan has room for one more small call: nothing spent, and
 *  neither window nearly empty. */
async function planHasRoom(): Promise<boolean> {
  const summary = await api.usageSummary().catch(() => null);
  if (!summary) return false;
  const nearlyEmpty = (usage: UsageWindow) => usage.limit > 0 && usage.remainingPct <= 10;
  return limitHits(summary).length === 0 && !nearlyEmpty(summary.weekly) && !nearlyEmpty(summary.fiveHour);
}

/**
 * After a finished reply, a guess at the message the person will probably send
 * next, shown grayed out in the empty box - Tab takes it, and nothing is sent.
 * A reply that ends on a question (Code, Chat or Bridge) gets its likely
 * answers instead, on a card under it (Chat.showReplyChoices).
 * Plan mode's guess is its own "go", which costs nothing. Everything else is one
 * short call to the house model, and is skipped whenever it would not fit: the
 * setting is off, the model is not a house model, a goal is working, something
 * is queued or typed, or the plan is nearly used up.
 */
async function offerNextPrompt(controller: ChatController, summary: string) {
  if (!signedIn || settings?.promptSuggestions === false) return;
  const bridge = controller.side === "bridge";
  if (bridge && !bridgeSuggestionsOn()) return;
  // main.ts sees "completed" before the chat view does, so the chat still reads
  // as running here; wait for the event to finish landing first.
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  if (controller.goal?.status === "active") return;
  // The words on screen: Code's closing summary, else the answer itself.
  const snapshot = controller.chat.messagesSnapshot();
  const answer = withoutAppNotes(snapshot.filter((m) => m.role === "assistant").pop()?.text ?? "");
  const reply = (controller.side === "code" ? summary.trim() : "") || answer.trim() || summary.trim();
  if (!reply) return;
  // Bridge sends do not keep recentAsks: read the person's messages instead.
  const asked = controller.recentAsks?.length
    ? controller.recentAsks
    : snapshot.filter((m) => m.role === "user").map((m) => m.text).slice(-3);
  if (asked.length === 0) return;
  // A video ask the AI only read has its questions open under the reply: no guess.
  if (isReadFirst(asked[asked.length - 1])) return;
  const seq = (controller.suggestSeq ?? 0) + 1;
  controller.suggestSeq = seq;
  // Still the answer to the newest run, with nothing queued or running since.
  const stillWanted = () =>
    controller.suggestSeq === seq &&
    !controller.running &&
    controller.queue.length === 0 &&
    controller.goal?.status !== "active";
  if (controller.suggestMode === "plan") {
    // Only a plan that invites "go" gets it; one that ended on a question waits
    // for the person's answer instead.
    if (/\bgo\b/i.test(reply) && stillWanted()) controller.chat.showSuggestion("go");
    return;
  }
  // Chat and Bridge get suggestions only for a reply that asks the person
  // something; the grayed-out guess after every reply stays a Code feature.
  if (controller.side !== "code" && !endsOnQuestion(reply)) return;
  // A Bridge chat runs the person's own agent; its suggestions come from a
  // small house model all the same.
  if (!bridge && (controller.model === FUSION_MODEL || !isHouseAlias(controller.model))) return;
  if (!(await planHasRoom())) return;
  const options = await api
    .suggestNextPrompt({
      asked,
      replyEnd: reply.slice(-2000),
      provider: bridge ? HOUSE_PROVIDER : controller.provider,
      model: suggestionModel(controller)
    })
    .catch(() => [] as string[]);
  if (!options.length || !stillWanted()) return;
  // A reply that ends on a question gets its answers as buttons; anything
  // else keeps the one grayed-out guess in the box.
  if (endsOnQuestion(reply)) {
    controller.chat.showReplyChoices(options, closingQuestion(reply));
    // The phone shows the same buttons under the same reply.
    if (publishesToPhone(controller.side, controller.ephemeral)) {
      const last = controller.chat.messagesSnapshot().filter((message) => message.role === "assistant").pop();
      remoteNoteChoices(controller.id, { question: closingQuestion(reply), options, forMs: last?.startedMs ?? null });
      publishThreadNow(controller);
    }
  } else controller.chat.showSuggestion(options[0]);
}

/** The date a spent window comes back, short enough for the divider. */
function formatResetDate(resetsAt: number | null): string | null {
  if (!resetsAt) return null;
  const date = new Date(resetsAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** The clock time a spent 5-hour window comes back. */
function formatResetTime(resetsAt: number | null): string | null {
  if (!resetsAt) return null;
  const date = new Date(resetsAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** One notice per chat per limit period; repeat attempts keep the notice. */
/**
 * HORMACHUELOS Fusion (free) ran out of room: every free account it can reach
 * is full for now. The run stops quietly (see `FUSION_FULL_MESSAGE`) and this
 * line says why, with the one thing to do about it - another model, one click
 * away. It lands after the reply has settled, so it sits under it.
 */
function showFusionFullNotice(controller: ChatController) {
  window.setTimeout(() => {
    const notice = controller.chat.addNotice({
      kind: "limit",
      title: "The free model is at full capacity",
      lines: ["Continue with another model, or try HORMACHUELOS Fusion (free) again later."],
      actionLabel: "Choose another model"
    });
    notice.querySelector(".line-action")?.addEventListener("click", () => {
      document.querySelector<HTMLElement>(".model-pill")?.click();
    });
  }, 0);
}

/** How the gateway begins its refusal of a free chat too long to read at once ("... for the free models", or "... for Haiku 5.5" before the second free name). */
const HAIKU_TOO_LONG = "This chat is too long for";

/** The gateway's own sentence when it refused a free run, in either wording (ipc.ts isFreeHaikuStop), or null. */
function freeHaikuRefusal(message: string | undefined): string | null {
  return (
    /(?:Free (?:Haiku|time)|This chat is too long for (?:Haiku 5\.5|the free models))[^\n"}]*/
      .exec(message ?? "")?.[0]
      .trim() ?? null
  );
}

/** Where a free account passes the one-time human check that unlocks Haiku. */
const ACCOUNT_URL = "https://hormachuelos.com/account.html";

/**
 * Free Haiku turned a run away. The reply ended quietly (no error line), so
 * this card under it says why and carries the one way on. `newChat` is the
 * main chat's; a side chat has none, and its too-long card goes without it.
 */
/** Wire a Start free hour button so it shows progress and resumes once started. */
function bindStartFreeHourButton(
  button: HTMLButtonElement | null | undefined,
  onStarted: () => void
) {
  if (!button) return;
  button.addEventListener("click", () => {
    if (button.disabled) return;
    const original = button.textContent || "Start free hour";
    button.disabled = true;
    button.textContent = "Starting...";
    void startFreeHourNow().then((started) => {
      if (started) {
        button.textContent = "Started";
        onStarted();
      } else {
        button.textContent = original;
        button.disabled = false;
      }
    });
  });
}

function showFreeHaikuNotice(chat: Chat, said: string, newChat: (() => void) | null) {
  let notice: NoticeContent = {
    kind: "limit",
    title: "Free time is unavailable",
    lines: [said],
    actionLabel: "Choose another model"
  };
  let startHour = false;
  let act = () => document.querySelector<HTMLElement>(".model-pill")?.click();
  if (said.startsWith(HAIKU_TOO_LONG)) {
    notice = {
      kind: "limit",
      title: "Keep going in a new chat",
      lines: ["This chat is too long for the free models to read at once. It stays in your sidebar."],
      ...(newChat ? { actionLabel: "New chat" } : {})
    };
    act = () => newChat?.();
  } else if (/used up/.test(said)) {
    notice = {
      kind: "limit",
      title: "Free time is used up for today",
      lines: ["It comes back at midnight (Manila time). A plan keeps Haiku 5.5, DeepSeek V4.1 Flash 1017 and every other model going."],
      actionLabel: "See plans"
    };
    act = () => void api.openExternal(PLANS_URL);
  } else if (/press Start/.test(said)) {
    // The hour ran out mid-run (or this app's copy of it was stale).
    notice = {
      kind: "limit",
      title: "Start a free hour to keep going",
      lines: ["Each free hour runs straight through once it starts - it cannot be paused."],
      actionLabel: "Start free hour"
    };
    startHour = true;
  } else if (/human check/.test(said)) {
    notice = {
      kind: "limit",
      title: "One quick check first",
      lines: ["Confirm you are human once on your account page, then send again."],
      actionLabel: "Open account page"
    };
    act = () => void api.openExternal(ACCOUNT_URL);
  }
  window.setTimeout(() => {
    const el = chat.addNotice(notice);
    const btn = el.querySelector<HTMLButtonElement>(".line-action");
    if (startHour) bindStartFreeHourButton(btn, () => chat.retryLast(el));
    else btn?.addEventListener("click", act);
  }, 0);
}

/** Each chat's Start card while it is on screen, so repeated sends add no second one. */
const startFreeHourCards = new WeakMap<Chat, HTMLElement>();

/**
 * A send on a free name with no free hour running: the draft is back in the
 * composer, and this card's Start begins the hour and sends it.
 */
function showStartFreeHourNotice(chat: Chat) {
  if (startFreeHourCards.get(chat)?.isConnected) return;
  const left = freeHaiku?.remainingMs ?? 0;
  const card = chat.addNotice({
    kind: "limit",
    title: "Start your free hour",
    lines: [
      "A free hour runs straight through once it starts - it cannot be paused.",
      `${freeHours(left)} of free time left today.`
    ],
    actionLabel: "Start free hour"
  });
  startFreeHourCards.set(chat, card);
  bindStartFreeHourButton(card.querySelector<HTMLButtonElement>(".line-action"), () => {
    startFreeHourCards.delete(chat);
    chat.sendDraft();
  });
}

/**
 * A run ended on an error the engine sorted (run-errors.ts). The reply stopped
 * quietly, and this card under it says what happened, carries the one way on,
 * and keeps the engine's own words a click away for support. `newChat` is the
 * main chat's; a side chat has none, so its too-long card goes without one.
 */
function showRunErrorNotice(chat: Chat, code: RunErrorCode, said: string, newChat: (() => void) | null) {
  const card = runErrorCard(code, said);
  const actions: Record<RunErrorAction, (() => void) | null> = {
    sign_in: () => openSignIn(false),
    settings: () => settingsModal.open(),
    retry: () => chat.retryLast(),
    new_chat: newChat,
    plans: () => void api.openExternal(PLANS_URL),
    models: () => document.querySelector<HTMLElement>(".model-pill")?.click()
  };
  const act = actions[card.action];
  window.setTimeout(() => {
    const notice = chat.addNotice({
      // A sign-in card clears itself once the account is back.
      kind: card.action === "sign_in" ? "auth" : "limit",
      title: card.title,
      lines: [card.line],
      details: said,
      ...(act ? { actionLabel: card.actionLabel } : {})
    });
    notice
      .querySelector(".line-action:not(.line-copy)")
      ?.addEventListener("click", () => (card.action === "retry" ? chat.retryLast(notice) : act?.()));
  }, 0);
}

/** Errors that already have their own notice (or divider) and need no card. */
function errorExplained(message: string | undefined): boolean {
  return message === LIMIT_STOP_MESSAGE || message === FUSION_FULL_MESSAGE || isFreeHaikuStop(message);
}

function showLimitNotice(controller: ChatController, hits: LimitHit[]) {
  // A Bridge chat runs on the user's own agent subscription: the app's plan limit is not its business.
  if (controller.side === "bridge") return;
  const key = hits.map((hit) => hit.resetsAt ?? 0).join("|");
  if (controller.lastLimitKey === key) return;
  controller.lastLimitKey = key;
  // The divider says when the window comes back; upgrading is the only action
  // it carries.
  const lines = hits.map((hit) => {
    const when = hit.clock ? formatResetTime(hit.resetsAt) : formatResetDate(hit.resetsAt);
    return when ? `${hit.label} resets ${when}` : `${hit.label} spent`;
  });
  // A trial that ran dry is the moment a plan is worth the most: buying one
  // starts a fresh, empty window at once (reset_account_window), so the pitch
  // is keep going now instead of waiting for the reset.
  const trial = accountPlan === "trial" && !trialExpired();
  const notice = controller.chat.addNotice(
    trial
      ? {
          kind: "limit",
          title: "Your trial's usage is used up for now",
          lines: [
            ...lines,
            `Don't want to wait? Pro (${PLAN_OFFER_PRICE} a month) starts you on a fresh week right away, with twelve times the trial's usage.`,
            "Or switch to HORMACHUELOS Fusion (free) in the model menu to keep working at no cost."
          ],
          actionLabel: PLAN_OFFER_ACTION
        }
      : {
          kind: "limit",
          title: "Usage limit reached",
          lines,
          actionLabel: "Upgrade plan"
        }
  );
  notice.querySelector(".line-action")?.addEventListener("click", () => {
    void api.openExternal(trial ? PLAN_OFFER_URL : PLANS_URL);
  });
}

/**
 * This PC is signed out of the account. Its usage reports are refused by the
 * account, so what it spends never lands - and the gateway, seeing traffic
 * with nothing reported, starts refusing every run as "usage has not been
 * reported". Restarting or updating changes none of that: only signing in
 * again does. So say it once, in the chat, next to the button that does it.
 *
 * Before 2026-10-21 the app kept this in a perf report nobody read, and the
 * client saw only "Reconnecting" (emailbypasser, 19 failed reports in a day).
 */
let deviceSignedOutNoticeShown = false;
function showDeviceSignedOutNotice(): void {
  if (side === "bridge" || active?.side === "bridge" || deviceSignedOutNoticeShown) return;
  deviceSignedOutNoticeShown = true;
  const notice = active?.chat.addNotice({
    kind: "auth",
    title: "This PC was signed out of your account",
    lines: [
      "Your usage can't reach your account from this PC, so the models stop answering until it's approved again.",
      "Sign in again on this PC, and you can carry on where you left off."
    ],
    actionLabel: "Sign in again"
  });
  if (!notice) {
    showToast("This PC was signed out of your account - sign in again to keep using the models.", true);
    return;
  }
  notice.querySelector(".line-action")?.addEventListener("click", () => openSignIn(false));
}

/**
 * The free month is over and no plan was bought: sending stops here, in every
 * chat, and the card offers the one way forward. It clears itself the moment
 * the account holds a plan again, because buying takes the trial date away.
 */
async function showTrialWall(): Promise<void> {
  if (!planGateOn() || side === "bridge") return;
  // The card names the free Haiku day when there is one, so it reads the day
  // first if nothing has yet.
  if (signedIn && !freeHaiku) await refreshFreeHaiku();
  const ends = trialEndLabel();
  const ended = trialExpired();
  const free = freeHaiku?.enabled ? freeHaiku : null;
  const target = active;
  if (target && target.side !== "bridge" && !target.trialNotice) {
    target.trialNotice = true;
    const card = target.chat.addNotice(
      free
        ? {
            kind: "limit",
            title: "Haiku 5.5 is free for you",
            lines: [
              `${freeHours(free.allowanceMs)} of Claude Haiku 5.5 every day, free - pick it in the model menu and start building.`,
              ended
                ? `Other models need a plan - Pro is ${PLAN_OFFER_PRICE} a month, 840M tokens a week. Your chats and files stay exactly as they are.`
                : "Other models need a plan - plans start at ₱560 a month. Your chats and files stay exactly as they are."
            ],
            actionLabel: ended ? PLAN_OFFER_ACTION : "See plans"
          }
        : {
            kind: "limit",
            title: ended ? "Your free month has ended" : "Choose a plan to start building",
            lines: ended
              ? [
                  ends
                    ? `The free trial that ran to ${ends} is over.`
                    : "The free trial is over.",
                  `Keep building with Pro - ${PLAN_OFFER_PRICE} a month, 840M tokens a week. Your chats and files stay exactly as they are.`
                ]
              : [
                  "This account has no plan yet.",
                  "Choose a plan on the website - plans start at ₱560 a month, and your chats and files stay exactly as they are."
                ],
            actionLabel: ended ? PLAN_OFFER_ACTION : "Choose a plan"
          }
    );
    card.querySelector(".line-action")?.addEventListener("click", () => {
      void api.openExternal(ended ? PLAN_OFFER_URL : PLANS_URL);
    });
  }
  // Signed in but plan-less after a trial is not the same as signed out: the
  // composer stays usable, the send button refuses.
  setTrialGates(true);
}

/** "1 hour", "2.5 hours", "30 minutes": the free day as the card says it. */
function freeHours(allowanceMs: number): string {
  const hours = Math.round((allowanceMs / 3_600_000) * 10) / 10;
  if (hours < 1) return `${Math.round(allowanceMs / 60_000)} minutes`;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/**
 * Every composer's no-plan hint. While Haiku 5.5 is free on the account it
 * says that model still goes; a send on it is let through (freeHaikuShown).
 */
function setTrialGates(on: boolean) {
  const haiku = on && freeHaiku?.enabled === true;
  for (const controller of controllers.values()) {
    const gated = on && controller.side !== "bridge";
    controller.chat.setTrialGate(gated, gated && haiku);
  }
  const panelGated = on && side !== "bridge";
  previewPanel.setTrialGate(panelGated, panelGated && haiku);
}

/** The wall came down: a plan is in force again. */
function clearTrialWall(): void {
  // Not gated on trialWallShown: a chat created while the month was out may
  // hold the composer gate without ever having shown the card.
  for (const controller of controllers.values()) controller.trialNotice = false;
  setTrialGates(false);
}

/**
 * The sign-in marker. One per chat: typing without an account shows this
 * instead of a run, and it is cleared the moment the session lands.
 */
function showLoginNotice(controller: ChatController) {
  if (controller.authNotice) return;
  controller.authNotice = true;
  const notice = controller.chat.addNotice({
    kind: "auth",
    title: "Log in to start building",
    lines: ["same account as the website"],
    actionLabel: "Log in"
  });
  notice.querySelector(".line-action")?.addEventListener("click", () => {
    openAccountModal({
      onSignedIn: () => void afterSignIn(),
      openExternal: (url) => void api.openExternal(url).catch(() => {})
    });
  });
}

/**
 * The fresh check in front of every run. False means the chat keeps the draft
 * and shows why; a failed check never blocks a run on its own.
 */
async function usageAllows(controller: ChatController): Promise<boolean> {
  // The free house name spends nothing, so a spent window never stops it.
  if (controller.model === FUSION_MODEL) return true;
  if (freeHaikuLeft(controller.model)) return true;
  try {
    let hits = limitHits(await api.usageSummary());
    if (hits.length > 0) {
      // The app's copy of the account window may predate usage coming back:
      // a rolling window refills a day at a time (8:00 AM Manila), and the
      // copy only changes when the app next reports. Ask the account once
      // before refusing, or a refilled client stays blocked until a restart.
      const fresh = await pullAccountUsage().catch(() => null);
      if (fresh) {
        await adoptServerUsage(fresh);
        hits = limitHits(await api.usageSummary());
      }
    }
    if (hits.length === 0) return true;
    showLimitNotice(controller, hits);
    return false;
  } catch {
    return true;
  }
}

/**
 * The allowance check in front of a Research report: the length to send, or the
 * plain reason nothing goes. A report is dear, so it must fit what the meter has
 * left; a failed read sends anyway - the meter still stops a run at the limit.
 */
async function researchAllowance(
  controller: ChatController,
  length: ResearchLength
): Promise<{ length: ResearchLength } | { reason: string }> {
  // These names spend nothing against the meter, so a spent window is no reason to hold them.
  if (controller.model === FUSION_MODEL || freeHaikuLeft(controller.model)) return { length };
  let fit;
  try {
    const rate = (await api.usageRates([controller.model]))[controller.model];
    if (!(rate > 0)) return { length };
    // The app's copy of the account window may predate usage coming back (see `usageAllows`): ask the account once before refusing.
    fit = await fitAfterRefresh(
      async () => reportFits(await api.usageSummary(), rate, length, RESERVE_BASE, isPeak(new Date())),
      async () => {
        const fresh = await pullAccountUsage().catch(() => null);
        if (fresh) await adoptServerUsage(fresh);
        return Boolean(fresh);
      }
    );
  } catch {
    return { length };
  }
  if (fit.ok) return { length };
  const message = fitMessage(fit, new Date());
  if (fit.shortFits && length !== "short") {
    // The chat counts as running while the card waits, and no run exists yet: without this the guard ends it as lost.
    controller.asking = true;
    const yes = await confirmAction({
      title: "Not enough allowance left",
      message: `${message} A Short report fits now.`,
      confirmLabel: "Make it Short",
      tone: "primary"
    });
    controller.asking = false;
    if (yes) return { length: "short" };
  } else {
    // The only explanation the student gets, about 25 words: it stays long enough to read.
    showToast(message, true, 8000);
  }
  return { reason: message };
}

/** What /review asks the AI to do; the words typed after it are its focus. */
const REVIEW_PROMPT =
  "Review the changes made in this project during this chat, the way a strict reviewer would: check them against what I asked for, and look for bugs, leftovers, broken edge cases and missed requirements. Use the self-review skill if you have it. Fix what is clearly wrong, then tell me plainly what you found and what you changed.";

const SECURITY_REVIEW_PROMPT =
  "Check this project for security holes: exposed API keys and secrets, open databases (Supabase row-level security), unprotected admin pages and APIs, injection, and weak sign-in. Use the security-check skill if you have it. Fix what you find, then tell me plainly what was wrong and what you changed.";

/** /init: the notes memory.rs reads into every run in this project. */
const INIT_PROMPT =
  "Write project notes in HORMACHUELOS.md at the root of this project - the file you read at the start of every chat here. Read the project first. Cover what it is, how to run, build and test it, how the folders are laid out, and the conventions the code follows. Keep it short (under 60 lines) and concrete. If HORMACHUELOS.md, AGENTS.md or CLAUDE.md already exists, update that file instead of writing a new one.";

/** How much of the main chat an /ask side chat starts from. */
const ASK_CONTEXT_MESSAGES = 10;
const ASK_CONTEXT_CHARS = 4_000;

/** Put ahead of every /ask question: the main chat's last request is context, not an order. */
const ASK_SIDE_NOTE =
  "(Side question asked while the main chat above keeps working. Answer only this question. Do not start, continue or redo the main chat's task - it is already being done. This chat is read-only: if asked to change, create or run anything, do not try any tool or helper - say in one line to ask in the main chat instead.)\n\n";

/** The welcome tour, lighting up the open chat's controls. */
async function startWelcomeTour() {
  // The tour shows the Code side's composer and fills it with app ideas.
  await codeChat();
  showWelcomeTour({
    composer: () => active?.chat.composerBox ?? null,
    tryIdea: (text) => {
      // Toggled to the Chat side mid-tour: the idea is not for a Chat chat.
      if (!active || active.side !== "code") return;
      const input = active.chat.input;
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    },
    // A new account that already has Boost meets its guide right after.
    onClose: () => queueBoostTour()
  });
}

/** True once the Boost guide is waiting for its moment, so the wallet refresh tick never queues it twice. */
let boostTourQueued = false;

/**
 * The Boost guide, once per PC, the first time Boost reaches this account
 * (after an update, or for a new account after the welcome tour). A Boost
 * card is opened first so the guide can light its parts.
 */
function queueBoostTour() {
  if (boostTourQueued || !walletFeatures.boosts || boostTourSeen() || !tourSeen()) return;
  boostTourQueued = true;
  afterCover(() => {
    // The welcome tour still showing: it queues this again when it closes.
    if (tourOpen()) {
      boostTourQueued = false;
      return;
    }
    // Started in the tray: the guide waits until the window is really shown.
    if (document.hidden) {
      document.addEventListener("visibilitychange", () => void startBoostTour(), { once: true });
      return;
    }
    void startBoostTour();
  });
}

/** Opens a Boost card in the chat on screen, waits for its platforms, then walks through it. */
async function startBoostTour(openCard = true) {
  if (!active) await codeChat();
  const controller = active;
  if (!controller) return;
  if (openCard) openBoostShop(controller, {});
  // The platforms arrive from the server; the guide waits up to 5 s for them.
  for (let waited = 0; waited < 5000 && !document.querySelector(".boost-card .boost-tiles"); waited += 200) {
    await new Promise((resolve) => window.setTimeout(resolve, 200));
  }
  showBoostTour({
    composer: () => active?.chat.composerBox ?? null,
    onClose: () => active?.chat.input.focus()
  });
}

/**
 * A house name from a maker the user also connected a key for (GPT 6.1 Terra
 * with an OpenAI key) still runs on the plan, and people expect their key to
 * pay for it. Said once per connected provider, the first time it happens,
 * with the way to the rows that do run on the key.
 */
function notePlanNotKey(controller: ChatController) {
  const option = findModelOption(controller.provider, controller.model);
  if (!option?.company) return;
  const keyed = connectedModelOptions().find((row) => connectProvider(row.provider)?.company === option.company);
  if (!keyed) return;
  const seenKey = `horma-plan-not-key-${keyed.provider}`;
  try {
    if (localStorage.getItem(seenKey)) return;
    localStorage.setItem(seenKey, "1");
  } catch {
    return;
  }
  const keyName = keyed.providerLabel;
  const notice = controller.chat.addNotice({
    kind: "limit",
    title: `${option.label} runs on your HORMACHUELOS plan`,
    lines: [
      `It is a HORMACHUELOS model, so it uses your plan's usage - not your ${keyName} key.`,
      `To spend your ${keyName} key instead, pick a model under Your keys in the model menu.`
    ],
    actionLabel: "Choose a model"
  });
  notice.querySelector(".line-action")?.addEventListener("click", () => modelPicker.openMenu());
}

/** Runs `show` once the account is signed in and the cover has gone. */
function afterCover(show: () => void) {
  // shortcut: polls twice a second, cheap and only while signed out or covered; a cover event would replace it.
  const timer = window.setInterval(() => {
    if (!signedIn || cover.visible) return;
    window.clearInterval(timer);
    window.setTimeout(show, 600);
  }, 500);
}

async function refreshWallet() {
  walletFeatures = signedIn ? await pullWalletFeatures() : { balance: false, boosts: false };
  if (sidebar) sidebar.setWallet(walletFeatures);
  for (const controller of controllers.values()) controller.chat.setBoostCommand(walletFeatures.boosts);
}

/** The words after "/boost" or "/boostingservices", or null when the text is not that command. */
function boostCommandWords(text: string): string | null {
  const match = /^\/(?:boost|boostingservices)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match ? (match[1] ?? "").trim() : null;
}

/**
 * The boost shop as a live card at the end of this chat. Only a person's own
 * send or click gets here: no agent tool, skill or reply can open it or pay.
 */
function openBoostShop(controller: ChatController, start: ShopStart) {
  const card = document.createElement("div");
  controller.chat.addCard("Boost", card);
  mountBoostShop(card, start, openBoosting, () => void startBoostTour(false));
}

/** Account menu > Boosting; "New boost" and "Order again" open the shop in the chat on screen. */
function openBoosting() {
  openBoostingPanel({
    newBoost: (start) => {
      if (active) openBoostShop(active, start);
      else showToast("Open a chat first, then type /boost");
    }
  });
}

/** Commands that act only when typed alone. */
const BARE_COMMANDS = ["clear", "help", "usage", "model", "fast", "rewind", "tour"];

/**
 * The composer's commands besides /goal. Returns what to send on: the text
 * itself when it is no command of the app's, the command's prompt for the
 * ones the AI carries out, or null once the app has done it itself.
 */
function appCommand(controller: ChatController, text: string): string | null {
  const match = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return text;
  const words = (match[2] ?? "").trim();
  // These take no words: "/help me fix this" is a message, not the command.
  if (words && BARE_COMMANDS.includes(match[1])) return text;
  const focus = words ? `\n\nFocus on: ${words}` : "";
  switch (match[1]) {
    case "clear":
      startNewThread();
      return null;
    case "help":
      controller.chat.addNotice({
        title: "Commands",
        lines: SLASH_COMMANDS.map((command) => `${command.name} - ${command.hint}`)
      });
      return null;
    case "usage":
      settingsPanel.open("account");
      return null;
    case "tour":
      startWelcomeTour();
      return null;
    case "model":
      modelPicker.openMenu();
      return null;
    case "effort":
      effortCommand(controller, words);
      return null;
    case "fast":
      if (!isFastAlias(controller.model)) {
        showToast("This model has no Fast switch");
        return null;
      }
      void changeFast(!modelPicker.isFast).then(() =>
        showToast(modelPicker.isFast ? "Fast on - billed at 2x usage" : "Fast off")
      );
      return null;
    case "plan":
      modePicker.setSelection("plan");
      void changeAgentMode("plan");
      if (words) return words;
      showToast("Plan mode - type the task to plan");
      return null;
    case "compact":
      controller.compactNext = true;
      if (words) return words;
      showToast("Your next message folds the older chat into a summary first");
      return null;
    case "rewind":
      void rewindLastReply(controller);
      return null;
    case "ask":
      if (!words) {
        showToast("Type your question after /ask");
        return null;
      }
      previewPanel.askSide(words, askContext(controller));
      return null;
    case "swarm": {
      const refusal = swarmRefusal({
        words,
        // An Ungrouped Code chat works in the workspace folder, helpers and
        // all (agent.rs gives it base_dir); only the Chat side has no folder.
        hasProject: Boolean(controller.scope) || controller.side === "code",
        freeModel: isFreeModel(controller.model) || controller.model === FUSION_MODEL,
        mode: modeOf(controller)
      });
      if (refusal) {
        showToast(refusal);
        return null;
      }
      // Sent as typed, so the chat reads back what was asked; the engine's
      // /swarm rule tells the AI what the word means. The send marks it.
      return text;
    }
    case "review":
      return REVIEW_PROMPT + focus;
    case "security-review":
      return SECURITY_REVIEW_PROMPT + focus;
    case "init":
      if (!controller.scope) {
        showToast("Open a project first - the notes are written into it");
        return null;
      }
      return INIT_PROMPT + focus;
    default:
      return text;
  }
}

/** "/effort high" sets the level by its name or label; a bare /effort opens the menu. */
function effortCommand(controller: ChatController, words: string) {
  if (!words) {
    modelPicker.openMenu();
    return;
  }
  const levels = effortLevelsFor({ provider: controller.provider, model: controller.model });
  const wanted = words.toLowerCase().replace(/\s+/g, "");
  const level = levels.find(
    (item) => item.id === wanted || item.label.toLowerCase().replace(/\s+/g, "") === wanted
  );
  if (!level) {
    showToast(`Effort is one of: ${levels.map((item) => item.label).join(", ")}`);
    return;
  }
  modelPicker.setEffort(level.id);
  void changeEffort(level.id);
  showToast(`Effort: ${level.label}`);
}

/** The main chat's recent words, for an /ask side chat to start from. */
function askContext(controller: ChatController): any[] {
  return controller.chat
    .messagesSnapshot()
    .filter((message) => (message.role === "user" || message.role === "assistant") && message.text)
    .slice(-ASK_CONTEXT_MESSAGES)
    .map((message) => ({
      role: message.role,
      content: message.text.slice(0, ASK_CONTEXT_CHARS),
      tool_call_id: null,
      tool_name: null,
      tool_calls: null
    }));
}

/**
 * /rewind: the files the last reply wrote go back to how they were before it,
 * and files it made are removed - from the run's own checkpoint.
 */
async function rewindLastReply(controller: ChatController) {
  if (controller.running) {
    showToast("Stop the reply first, then /rewind");
    return;
  }
  const ok = await confirmAction({
    title: "Undo the last reply's file changes?",
    message:
      "Files the last reply changed go back to how they were before it, and files it created are deleted. Edits you made to those files since then are lost too.",
    confirmLabel: "Undo changes"
  });
  if (!ok) return;
  try {
    const count = await api.restoreCheckpoint(controller.id);
    showToast(
      count > 0
        ? `Undid ${count} file change${count === 1 ? "" : "s"}`
        : "Nothing to undo - the last reply changed no files"
    );
  } catch (error) {
    showToast(`Could not undo: ${String(error)}`);
  }
}

/** The objective typed after /goal, or null when the text is not the command. */
function goalCommandText(text: string): string | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  return (match[1] ?? "").trim();
}

/**
 * "/goal <objective>" typed in the composer, or the objective a message became
 * under Ultra's armed bar. With no words the command only explains itself or
 * reports the goal already in force - it sets nothing.
 */
function applyGoal(
  controller: ChatController,
  text: string,
  attachments: AttachmentInfo[] = []
) {
  if (controller.side !== "code") {
    controller.goalArmed = false;
    return;
  }
  if (!text) {
    const goal = controller.goal;
    if (goal) {
      showToast(`Goal ${goal.status}: ${goal.text}`);
    } else {
      // Nothing to set yet: the command goes back into the box, ready for its
      // words, so the guidance is something to type into rather than to read.
      controller.chat.beginGoalCommand();
      showToast("Type the objective after /goal, then press Enter");
    }
    return;
  }
  const existed = controller.goal !== undefined;
  controller.goal = { text, status: "active" };
  controller.goalContinues = 0;
  // The objective is in force now, so the armed bar has done its job.
  controller.goalArmed = false;
  if (!controller.persisted && controller.title === "New chat") {
    controller.title = titleFromMessage(text);
  }
  controller.chat.setGoal(controller.goal);
  void persistThread(controller);
  showToast(existed ? "Goal updated" : "Goal active - it keeps working until done");
  // Setting a goal starts the work: the objective itself becomes the first
  // message, so the run begins now instead of waiting for a second send.
  if (controller.running) {
    controller.queue.push({ id: crypto.randomUUID(), text, attachments });
    controller.chat.setQueue(controller.queue);
  } else {
    void submitPrompt(controller, text, attachments);
  }
}

/** How long an achieved goal's Done bar stays before it clears itself. */
const GOAL_DONE_LINGER_MS = 5000;

/**
 * Put a goal away - cleared by the person, or achieved and done showing. The
 * chat goes back to plain messages; the next goal starts with /goal.
 */
function closeGoal(controller: ChatController) {
  const goal = controller.goal;
  if (!goal) return;
  controller.goalArmed = false;
  controller.goal = undefined;
  controller.goalContinues = 0;
  controller.chat.setGoal(null);
  controller.chat.setGoalArmed(controller.goalArmed);
  void persistThread(controller);
}

/** Keep-goal turns before the goal pauses itself instead of looping forever. */
const GOAL_TURN_LIMIT = 12;

/** The quiet prompt each automatic goal turn carries. */
const GOAL_CONTINUE_PROMPT = "Continue toward the goal.";

/** The final line that tells the app a goal is achieved. */
const GOAL_MARKER = "GOAL DONE";

/** The line that tells the app a goal waits on the person. */
const GOAL_BLOCKED_MARKER = "GOAL BLOCKED";

/**
 * The objective rides with every prompt while it is active, so the model picks
 * the work back up on its own instead of waiting for "continue" each turn.
 */
function goalPromptFor(controller: ChatController, text: string): string {
  const goal = controller.goal;
  if (!goal || goal.status !== "active") return text;
  return [
    `[Goal - keep working toward it] ${goal.text}`,
    "Take the next useful step yourself; the person should not have to say continue.",
    `When the goal is fully achieved, end your final message with a line that says exactly: ${GOAL_MARKER}`,
    `If you are blocked on a decision or access only the person can give, say what you need, end with a line that says exactly: ${GOAL_BLOCKED_MARKER}, and stop.`,
    "",
    text
  ].join("\n");
}

/**
 * One completed run, one decision: an active goal earns the next turn by
 * itself. False means nothing follows - it is paused, done, or out of budget.
 */
function planGoalContinuation(controller: ChatController): boolean {
  const goal = controller.goal;
  if (!goal || goal.status !== "active") return false;
  // A Bridge chat never sends turns by itself: providers (Google for
  // Antigravity) allow their apps only in chats a person drives.
  if (controller.side === "bridge") return false;
  if (controller.goalContinues >= GOAL_TURN_LIMIT) {
    goal.status = "paused";
    controller.chat.setGoal(goal);
    showToast("Goal paused - it reached its automatic-turn limit; Resume to keep going");
    return false;
  }
  controller.goalContinues += 1;
  return true;
}

/**
 * The mode a message runs in: the picker's, or the one the message asks for
 * (the video steps send theirs in Motion) - never over Plan, Ask or Agentic,
 * which the user picked on purpose.
 */
function runProfile(asked?: AgentMode): AgentMode {
  const picked = modePicker.value;
  return asked && !["plan", "ask", "agentic"].includes(picked) ? asked : picked;
}

/**
 * Send a message down the normal path. Returns null when the run started, or
 * the plain reason it did not - a phone prompt has no screen to read the card
 * from, so the reason travels back with the command.
 */
async function submitPrompt(
  controller: ChatController,
  text: string,
  attachments: AttachmentInfo[] = [],
  /** `remote` marks a prompt that arrived from a paired phone: its run keeps
   *  the desk's approval gate for every step that changes this PC. `quiet`
   *  marks a goal's own continuation: no user bubble, no fresh budget.
   *  `profile` runs this one message in another mode (the video steps send
   *  theirs in Motion) unless the user picked a mode that must stay.
   *  `research` asks for a Research report of that length (Chat side only). */
  options: { remote?: boolean; quiet?: boolean; profile?: AgentMode; swarm?: boolean; research?: ResearchLength; citationStyle?: CitationStyle; displayText?: string } = {}
): Promise<string | null> {
  let research = controller.side === "chat" ? options.research : undefined;
  const citationStyle = research ? options.citationStyle : undefined;
  if (!signedIn) {
    // No account, no run: the card explains, and the draft stays in the box.
    showLoginNotice(controller);
    if (!options.quiet) controller.chat.restoreDraft(text, attachments, research, citationStyle);
    showToast("Log in to use AI models");
    return "Log in to use AI models on this computer.";
  }
  // A Bridge chat runs the user's own coding agent: no plan, usage or key here.
  if (controller.side === "bridge") return submitBridgePrompt(controller, text, attachments, options);
  // A chat on a key the user connected is theirs: no plan, no usage window and
  // no account key stand between it and its provider.
  const ownKey = isOwnKeyProvider(controller.provider);
  const planOnly = ownKey
    ? undefined
    : controller.side === "chat"
      ? (chatLock(controller.model) ?? undefined)
      : planLock(controller.model);
  if (planOnly) {
    // A name this plan does not carry is caught before the message goes up,
    // so the chat is unchanged and the draft is still the user's to fix.
    showToast(`This name is on ${planOnly} - pick another model or switch plans`);
    if (!options.quiet) controller.chat.restoreDraft(text, attachments, research, citationStyle);
    return `This model is on the ${planOnly} plan.`;
  }
  if (!ownKey && planGateOn() && !freeHaikuShown(controller.model)) {
    // No plan in force: the card is already on screen, the draft is kept.
    void showTrialWall();
    if (!options.quiet) controller.chat.restoreDraft(text, attachments, research, citationStyle);
    const ended = trialExpired();
    if (freeHaiku?.enabled) {
      showToast("This model needs a plan - Haiku 5.5 and DeepSeek V4.1 Flash 1017 are free");
      return "This model needs a plan - Haiku 5.5 and DeepSeek V4.1 Flash 1017 are free on this account, pick one in the model menu.";
    }
    showToast(ended ? "Your free month has ended" : "Choose a plan to start building");
    return ended
      ? "The free month on this account has ended."
      : "This account has no plan yet - choose a plan on the website.";
  }
  if (!ownKey && isFreeModel(controller.model) && !freeHaiku) await refreshFreeHaiku();
  if (!ownKey && freeHourWaiting(controller.model)) {
    // Free hours are left today and none runs: the draft waits for Start.
    if (!options.quiet) controller.chat.restoreDraft(text, attachments, research, citationStyle);
    showStartFreeHourNotice(controller.chat);
    return "Free time is not running - press Start free hour in the app to begin one.";
  }
  // The model's key and the usage window are independent, so the key fetch
  // starts now and both are ready together - a queued send does not pay the
  // trips one after the other before its run can begin.
  const keyReady = ownKey ? Promise.resolve() : ensureProviderKey(controller.provider);
  // The chat counts as running from here: a second send while the usage check
  // is out queues behind this one instead of starting a run of its own.
  const seq = (controller.sendSeq = (controller.sendSeq ?? 0) + 1);
  const aborted = () => controller.sendSeq !== seq || !controllers.has(controller.id) || !signedIn;
  const releaseStart = () => {
    if (controller.sendSeq === seq) controller.starting = false;
  };
  controller.running = true;
  controller.starting = true;
  const allowed = ownKey || (await usageAllows(controller));
  if (aborted()) {
    releaseStart();
    return null;
  }
  if (!allowed) {
    controller.running = false;
    releaseStart();
    if (!options.quiet) controller.chat.restoreDraft(text, attachments, research, citationStyle);
    showToast("Usage limit reached");
    return "Usage limit reached - the account's window is spent until it resets.";
  }
  if (research && !ownKey) {
    const check = await researchAllowance(controller, research);
    if (aborted()) {
      releaseStart();
      return null;
    }
    if ("reason" in check) {
      controller.running = false;
      releaseStart();
      if (!options.quiet) controller.chat.restoreDraft(text, attachments, research, citationStyle);
      return check.reason;
    }
    // "Make it Short" resends the same message as a Short report: the bubble's chip reads it too.
    research = check.length;
  }
  if (!ownKey) notePlanNotKey(controller);
  // A goal paused or cleared while its own turn was on the way stops it here.
  if (options.quiet && controller.goal?.status !== "active") {
    controller.running = false;
    releaseStart();
    return "The goal was paused on the computer.";
  }
  controller.runGoal = controller.goal;
  controller.runRemote = options.remote ?? false;
  if (!options.quiet) {
    // A person talking to the chat refreshes the goal's automatic-turn budget:
    // the limit exists to stop runaway loops, not answered questions.
    controller.goalContinues = 0;
    const shown = options.displayText ?? text;
    controller.chat.addUser(shown, attachments, research, citationStyle);
    controller.recentAsks = [...(controller.recentAsks ?? []), shown].slice(-3);
    controller.suggestMode = controller.side === "code" ? modePicker.value : undefined;
    controller.suggestSeq = (controller.suggestSeq ?? 0) + 1;
    if (!controller.persisted && controller.title === "New chat") {
      controller.title = titleFromMessage(shown);
    }
  }
  controller.updatedMs = Date.now();
  // A Stop pressed for the run before must not reach this one.
  runGuard.runStarted(controller.id);
  // The model stays switchable while a run is in flight, but this run keeps
  // the one it was sent with: both are captured in the payload below.
  controller.chat.setRunning(true);
  syncSidebar();
  workspace.clearConsole();
  controller.chat.addAssistant();
  // Until the run's first activity lands the send can still come back: the
  // recall cancels a run that has read nothing - free.
  if (!options.quiet)
    controller.chat.armSendRecall(() => {
      controller.sendSeq = (controller.sendSeq ?? 0) + 1;
      if (controller.starting) {
        controller.starting = false;
        controller.running = false;
        syncSidebar();
      }
      void api.stopAgent(controller.id);
    });
  // A quiet continuation adds no user message, so its history keeps the last
  // reply instead of slicing away the just-sent prompt, which the run adds
  // itself (attachments and all).
  const transcript = currentMessagesForHistory(controller);
  const history = options.quiet ? transcript : transcript.slice(0, -1);
  // A long history arms auto-compact: this send folds everything older than
  // the recent tail into a summary first. The size is measured on the history
  // itself, so it holds after a restart too. A compaction asked for last time
  // that never came (a failed summary) waits for more history before trying
  // again, so a failing summariser is not paid for on every message. The
  // boundary in force when the run left is stashed so the reply's Compacted
  // event maps back onto it.
  if (controller.compactAsked !== undefined) {
    controller.compactMissedAt = controller.compactAsked;
    controller.compactAsked = undefined;
  }
  const historySize = historyTokens(history);
  const retryFloor = (controller.compactMissedAt ?? 0) * COMPACT_RETRY_GROWTH;
  const compact =
    controller.compactNext === true ||
    (historySize >= compactBudget(controller.model) && historySize >= retryFloor);
  controller.compactNext = undefined;
  const swarm = options.swarm === true;
  if (compact) controller.compactAsked = historySize;
  controller.compactBase = controller.compact?.dropCount ?? 0;
  // The picked model's key is in hand before the run starts, so the engine
  // never gets to answer with its "no API key" line.
  await keyReady;
  if (aborted()) {
    releaseStart();
    return null;
  }
  // A file attached to a Chat-side message is a file read on this PC: from
  // here on the chat's link guard holds.
  if (controller.side === "chat" && attachments.length > 0) controller.readLocal = true;
  const args = {
    sessionId: controller.id,
    prompt: goalPromptFor(controller, text),
    history,
    profile: runProfile(options.profile),
    attachments,
    provider: controller.provider,
    model: controller.model,
    // Only the fast name honours this; every other run ignores it.
    fast: settings?.fastMode ?? false,
    // Only Claude Opus 5.5 and Sonnet 5.5 honour this.
    fusion: settings?.fusion ?? false,
    // Whether the free names are on free time; unread leaves it to the engine.
    freeTime: freeHaiku ? freeHaiku.reason === null : undefined,
    compact,
    swarm,
    remote: options.remote ?? false,
    // The chat's own project: it keeps working there even if another
    // project is opened while it runs.
    scoped: true,
    project: controller.scope,
    // Set only for a Chat-side message sent with Research on (see `research` above).
    ...(research ? { research, ...(citationStyle ? { citationStyle } : {}) } : {}),
    ...(controller.ephemeral ? { ephemeral: true } : {}),
    ...customModeFields()
  };
  try {
    if (controller.side !== "chat") await storeRunEffort(controller);
    if (aborted()) return null;
    await api.runAgent(
      controller.side === "chat"
        ? chatRunArgs(args, controller.readLocal, chatEffortFor(controller.model), chatGroupFor(controller.id))
        : args
    );
  } catch (error) {
    if (aborted()) return null;
    controller.running = false;
    controller.chat.setRunning(false);
    syncSidebar();
    controller.chat.handleEvent({
      kind: "error",
      session_id: controller.id,
      message: String(error)
    } as AgentEvent);
    void persistThread(controller);
    return String(error);
  } finally {
    releaseStart();
  }
  void persistThread(controller);
  return null;
}

/**
 * One Bridge turn: the chat's agent, in the chat's folder, under the approval
 * level on screen. Its events come back on the usual channel and draw the
 * transcript; the agent's own session id is kept so the next turn continues.
 */
async function submitBridgePrompt(
  controller: ChatController,
  text: string,
  attachments: AttachmentInfo[],
  options: { remote?: boolean; quiet?: boolean; displayText?: string }
): Promise<string | null> {
  if (options.quiet) {
    return "Automatic background prompts are disabled in Bridge mode.";
  }
  if (controller.running || controller.bridgeRunActive) {
    // A refused phone message stays on the phone, not in this PC's box.
    if (!options.remote) controller.chat.restoreDraft(text, attachments);
    return "This chat is already running.";
  }
  controller.running = true;
  controller.starting = true;
  controller.bridgeRunActive = true;
  controller.bridgeSendCancelled = false;
  controller.bridgeTurnErrored = false;
  controller.chat.setRunning(true);
  syncSidebar();

  try {
    if (!bridgeAgents.length) await refreshBridgeAgents();
    const stillAlive = controllers.has(controller.id) && !controller.bridgeSendCancelled;
    const agent = bridgeAgentOf(controller);
    if (!stillAlive || !agent) {
      controller.running = false;
      controller.chat.setRunning(false);
      syncSidebar();
      if (!agent) {
        if (!options.quiet) controller.chat.restoreDraft(text, attachments);
        showToast("No coding agent found on this PC");
        return "No coding agent found on this PC.";
      }
      return null;
    }
    controller.bridgeAgent = agent.id;
    const earlier = controller.chat.snapshotForStorage();
    const prevSession = controller.bridgeSession ?? null;
    const prevSessionAgent = controller.bridgeSessionAgent;
    const prevMoved = controller.bridgeMoved === true;
    const switchedAgent = prevSessionAgent !== agent.id;
    const handoff = (switchedAgent || prevMoved) && hasConversation(earlier);
    const previous = bridgeAgents.find((item) => item.id === prevSessionAgent)?.name ?? "another agent";
    const from = prevMoved ? `${previous}, which worked in a separate copy of this folder until now` : previous;
    const resumeId = switchedAgent || prevMoved || !prevSession ? null : prevSession;

    // Snapshot and clear Compare BEFORE awaiting copy creation (C10, M16).
    // A phone message runs one agent only: Compare stays armed for the next message typed here.
    const rawTwin = controller === active && !options.remote ? compareAgent : null;
    const twinAgent = rawTwin ? bridgeAgents.find((item) => item.id === rawTwin) : null;
    const agentDriver = agent.driver ?? agent.id;
    const twinDriver = twinAgent?.driver ?? twinAgent?.id ?? "";
    const validTwin =
      twinAgent &&
      twinAgent.id !== agent.id &&
      twinDriver !== agentDriver &&
      !BRIDGE_NO_COMPARE.has(agentDriver) &&
      !BRIDGE_NO_COMPARE.has(twinDriver)
        ? twinAgent.id
        : null;
    if (rawTwin !== null) {
      compareAgent = null;
      paintBridgePicker();
    }
    if (validTwin && !controller.bridgeCopy && !controller.bridgeCopyWanted && controller.scope) {
      if (await isCopyPossible(controller.scope)) {
        controller.bridgeCopyWanted = true;
      }
    }
    const twinWantsCopy = Boolean(controller.bridgeCopy || controller.bridgeCopyWanted);

    // "Separate copy": made with the first message; abort without modifying the real folder if it fails (C5).
    let createdCopy = false;
    if (controller.bridgeCopyWanted && !controller.bridgeCopy && controller.scope) {
      controller.chat.handleEvent({
        kind: "notice",
        session_id: controller.id,
        text: `Making a separate copy of ${folderLabel(controller.scope)} for this chat...`
      } as AgentEvent);
      try {
        const copy = await api.bridgeCopyStart(controller.scope, controller.id);
        controller.bridgeCopy = copy.path;
        controller.bridgeCopyChanged = copy.changed;
        createdCopy = true;
      } catch (error) {
        const reason = `Could not make a separate copy: ${String(error)}`;
        controller.bridgeCopyWanted = true;
        controller.running = false;
        controller.chat.setRunning(false);
        syncSidebar();
        paintCopyChip(controller);
        controller.chat.handleEvent({ kind: "error", session_id: controller.id, message: reason } as AgentEvent);
        if (!options.quiet) controller.chat.restoreDraft(text, attachments);
        showToast(reason, true);
        return reason;
      }
    }
    if (controller.bridgeSendCancelled || !controllers.has(controller.id)) {
      if (createdCopy) {
        await api.bridgeCopyDiscard(controller.id, true).catch(() => {});
        controller.bridgeCopy = undefined;
        controller.bridgeCopyChanged = undefined;
      }
      controller.running = false;
      controller.chat.setRunning(false);
      syncSidebar();
      return null;
    }
    controller.bridgeCopyWanted = false;
    paintCopyChip(controller);

    const shown = options.displayText ?? text;
    if (!options.quiet) {
      controller.chat.addUser(shown, attachments);
      if (!controller.persisted && controller.title === "New chat") controller.title = titleFromMessage(shown);
    }
    controller.updatedMs = Date.now();
    runGuard.runStarted(controller.id);
    controller.chat.addAssistant();
    if (handoff) {
      controller.chat.handleEvent({
        kind: "notice",
        session_id: controller.id,
        text: prevMoved
          ? `${agent.name} carries on in ${folderLabel(controller.scope)}, with the conversation so far.`
          : `Handed over from ${from} to ${agent.name}, with the conversation so far.`
      } as AgentEvent);
    }

    const files = attachments.map((file) => file.path).filter(Boolean);
    const typed = files.length ? `${text}\n\nFiles: ${files.join(", ")}` : text;
    const prompt = handoff ? handoffPrompt(earlier, from, typed) : typed;
    if (validTwin) {
      void startCompare(controller, validTwin, text, attachments, twinWantsCopy);
    }
    try {
      controller.starting = false;
      const session = await api.bridgeRun({
        sessionId: controller.id,
        agent: agent.id,
        prompt,
        cwd: controller.bridgeCopy ?? controller.scope ?? "",
        resume: resumeId,
        // A message from the phone always asks before a step changes this
        // computer, whatever the desk's level: the yes comes from a person.
        mode: options.remote ? "ask" : bridgeModeFor(modePicker.approvalOption.id),
        ...fitSelection(
          bridgeModels.get(agent.id) ?? [],
          controller.bridgeSelection ?? loadBridgeSelectionFor(localStore(), agent.id)
        )
      });
      // Commit session/handoff state only after bridgeRun succeeds (C8, C9).
      controller.bridgeSessionAgent = agent.id;
      controller.bridgeMoved = false;
      controller.bridgeSession = session ?? resumeId;
      if (controller.bridgeCopy) void refreshCopy(controller);
      if (controllers.has(controller.id)) void persistThread(controller);
      // The reply used some of the plan: its limits are read again (once Usage has been opened).
      refreshProviderLimits(agent.id);
    } catch (error) {
      controller.bridgeSession = prevSession;
      controller.bridgeSessionAgent = prevSessionAgent;
      controller.bridgeMoved = prevMoved;
      controller.running = false;
      controller.chat.setRunning(false);
      syncSidebar();
      if (!controller.bridgeTurnErrored) {
        controller.chat.handleEvent({ kind: "error", session_id: controller.id, message: String(error) } as AgentEvent);
      }
      if (controllers.has(controller.id)) void persistThread(controller);
    }
    return null;
  } finally {
    controller.starting = false;
    controller.bridgeRunActive = false;
    if (controller.running) {
      controller.running = false;
      controller.chat.setRunning(false);
      syncSidebar();
    }
    if (controllers.has(controller.id) && !controller.bridgeSendCancelled && !controller.bridgeTurnErrored) {
      void drainQueue(controller);
    }
  }
}

/** A folder's own name, for the copy's messages. */
function folderLabel(folder: string | null | undefined): string {
  return folder?.split(/[\\/]/).filter(Boolean).pop() ?? "the folder";
}

/** Whether a folder can have a separate copy (caches true, short TTL for false so git init unlocks without restart). */
const copyPossibleCache = new Map<string, { value: boolean; at: number }>();
const copyPossibleInflight = new Map<string, Promise<boolean>>();
const copyChipSeq = new WeakMap<ChatController, number>();
async function isCopyPossible(folder: string): Promise<boolean> {
  const cached = copyPossibleCache.get(folder);
  if (cached && (cached.value || Date.now() - cached.at < 5000)) return cached.value;
  let pending = copyPossibleInflight.get(folder);
  if (!pending) {
    pending = api
      .bridgeCopyPossible(folder)
      .then((value) => {
        copyPossibleCache.set(folder, { value, at: Date.now() });
        return value;
      })
      .catch(() => false)
      .finally(() => copyPossibleInflight.delete(folder));
    copyPossibleInflight.set(folder, pending);
  }
  return pending;
}

/** The chip under a Bridge chat's message box: "Same folder" / "Separate copy". */
function mountCopyChip(controller: ChatController) {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "copy-chip";
  chip.hidden = true;
  chip.append(icon("git", 13), Object.assign(document.createElement("span"), { className: "copy-chip-label" }));
  chip.addEventListener("click", () => copyChipClicked(controller));
  controller.copyChip = chip;
  controller.chat.mountStatus(chip);
  if (controller.bridgeCopy) void refreshCopy(controller);
  else void paintCopyChip(controller);
}

async function paintCopyChip(controller: ChatController) {
  const chip = controller.copyChip;
  if (!chip) return;
  const label = chip.querySelector<HTMLElement>(".copy-chip-label");
  if (!label) return;
  const seq = (copyChipSeq.get(controller) ?? 0) + 1;
  copyChipSeq.set(controller, seq);
  if (controller.bridgeCopy) {
    const changed = controller.bridgeCopyChanged ?? 0;
    label.textContent = changed ? `Separate copy · ${changed} changed` : "Separate copy";
    chip.classList.add("on");
    chip.title = "This chat works in its own copy of the folder. Click to keep its changes or discard the copy.";
    chip.setAttribute("aria-haspopup", "menu");
    chip.hidden = false;
    return;
  }
  chip.removeAttribute("aria-haspopup");
  // Before the first message only: the choice is where the chat starts.
  const folder = controller.scope;
  const isFresh = () => !controller.running && !hasConversation(controller.chat.snapshotForStorage());
  if (!folder || !isFresh()) {
    chip.hidden = true;
    return;
  }
  const ok = await isCopyPossible(folder);
  if ((copyChipSeq.get(controller) ?? 0) !== seq || controller.bridgeCopy || !isFresh()) {
    chip.hidden = !controller.bridgeCopy;
    return;
  }
  const wanted = controller.bridgeCopyWanted === true;
  label.textContent = wanted ? "Separate copy" : "Same folder";
  chip.classList.toggle("on", wanted);
  chip.setAttribute("aria-pressed", String(wanted));
  chip.title = wanted
    ? "The first message makes a copy of this folder for the chat. Its changes stay apart until you keep them. Click to work in the folder itself."
    : "The agent works in the folder itself. Click to give this chat its own copy, so its changes stay apart until you keep them.";
  chip.hidden = !ok;
}

function copyChipClicked(controller: ChatController) {
  const chip = controller.copyChip;
  if (!chip) return;
  if (!controller.bridgeCopy) {
    if (controller.running || hasConversation(controller.chat.snapshotForStorage())) {
      void paintCopyChip(controller);
      return;
    }
    controller.bridgeCopyWanted = !controller.bridgeCopyWanted;
    void paintCopyChip(controller);
    return;
  }
  const changed = controller.bridgeCopyChanged ?? 0;
  const busy = controller.running || controller.bridgeCopyBusy === true;
  const rect = chip.getBoundingClientRect();
  showRichMenu(
    rect.left,
    rect.top - 6,
    [
      {
        label: `Keep changes in ${folderLabel(controller.scope)}`,
        detail: busy ? "Wait for the agent to finish" : changed ? `${changed} ${changed === 1 ? "file" : "files"} changed in the copy` : "Nothing changed yet",
        icon: "check",
        disabled: busy,
        run: () => void keepCopy(controller)
      },
      {
        label: "Discard copy",
        detail: "Remove the copy and its changes",
        icon: "trash",
        danger: true,
        disabled: busy,
        run: () => void discardCopy(controller)
      }
    ],
    "Separate copy",
    true,
    chip
  );
}

async function refreshCopy(controller: ChatController) {
  try {
    const info = await api.bridgeCopyStatus(controller.id);
    controller.bridgeCopyChanged = info.changed;
    void paintCopyChip(controller);
  } catch (error) {
    const msg = String(error);
    if (/no copy|not found|no such file|does not exist/i.test(msg)) {
      leaveCopy(controller);
    } else {
      void paintCopyChip(controller);
    }
  }
}

/** Apply the copy's changes to the real folder; the chat carries on there. */
async function keepCopy(controller: ChatController) {
  if (controller.running || controller.bridgeCopyBusy) return;
  controller.bridgeCopyBusy = true;
  try {
    const changed = await api.bridgeCopyKeep(controller.id);
    leaveCopy(controller);
    const folder = folderLabel(controller.scope);
    showToast(changed ? `${changed} ${changed === 1 ? "file" : "files"} changed in ${folder}` : `Nothing to keep - the copy is removed`);
  } catch (error) {
    showToast(String(error), true);
    void refreshCopy(controller);
  } finally {
    controller.bridgeCopyBusy = false;
  }
}

async function discardCopy(controller: ChatController) {
  if (controller.running || controller.bridgeCopyBusy) return;
  const confirmed = await confirmAction({
    title: "Discard this copy?",
    message: "The copy and every change in it will be gone. Your folder stays as it is.",
    confirmLabel: "Discard copy"
  });
  if (!confirmed || controller.running || controller.bridgeCopyBusy) return;
  controller.bridgeCopyBusy = true;
  try {
    await api.bridgeCopyDiscard(controller.id);
    leaveCopy(controller);
    showToast("Copy discarded");
  } catch (error) {
    showToast(String(error), true);
    void refreshCopy(controller);
  } finally {
    controller.bridgeCopyBusy = false;
  }
}

function leaveCopy(controller: ChatController) {
  controller.bridgeCopy = undefined;
  controller.bridgeCopyChanged = undefined;
  controller.bridgeSession = null;
  controller.bridgeMoved = true;
  void paintCopyChip(controller);
  void persistThread(controller);
}

/** A new Bridge chat beside `from`, in its folder, sent the same message by another agent. */
async function startCompare(
  from: ChatController,
  agentId: string,
  text: string,
  attachments: AttachmentInfo[],
  wantCopy = Boolean(from.bridgeCopy || from.bridgeCopyWanted)
) {
  if (splitIds.length >= SPLIT_MAX) {
    showToast(`Split view holds ${SPLIT_MAX} sessions - close one to compare.`);
    return;
  }
  const twin = createController({
    side: "bridge",
    scope: from.scope,
    bridgeAgent: agentId,
    bridgeSelection: loadBridgeSelectionFor(localStore(), agentId),
    bridgeCopyWanted: wantCopy
  });
  await openInSplit(twin.id, { target: from.id, edge: "right" }, null);
  if (!splitIds.includes(twin.id)) return;
  // The person keeps typing in the chat they were in.
  if (splitIds.includes(from.id)) focusPane(from, true);
  await submitBridgePrompt(twin, text, attachments, {});
}

/**
 * A chat's name from its first message: one line, cut at a word so the
 * sidebar shows whole words, with an ellipsis when it was cut.
 */
function titleFromMessage(text: string): string {
  // The typed words name the chat; a message that is only a paste takes its first words.
  const { typed, pastes } = splitPasted(text);
  const line = (typed || pastes[0] || "").replace(/\s+/g, " ").trim();
  if (!line) return "New chat";
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  const space = cut.lastIndexOf(" ");
  return `${(space > 30 ? cut.slice(0, space) : cut).replace(/[\s,.;:-]+$/, "")}…`;
}

/**
 * Every side-chat tab owns its session id, so its events never bleed into the
 * main thread. The tab keeps its own transcript and follows the composer's
 * model; side chats are not persisted as saved threads.
 */
async function submitSidePrompt(request: SideRunRequest) {
  // A side-chat message is the user talking too, so the pane comes back the
  // same way it does from the main composer.
  previewPanel.resumeControl();
  if (!signedIn) {
    previewPanel.failRun(
      request.sessionId,
      "Log in to use AI models - the account panel sits at the bottom of the sidebar."
    );
    showToast("Log in to use AI models");
    return;
  }
  // The pane's tabs run on the Code chat's model, never a Chat name (none on screen: the default).
  const codeActive = active?.side === "code" ? active : null;
  const sideOwnKey = isOwnKeyProvider(codeActive?.provider);
  if (!sideOwnKey && planGateOn() && !freeHaikuShown(codeActive?.model)) {
    previewPanel.failRun(
      request.sessionId,
      freeHaiku?.enabled
        ? "This model needs a plan - Haiku 5.5 and DeepSeek V4.1 Flash 1017 are free on this account, pick one in the model menu."
        : trialExpired()
          ? "Your free month has ended - choose a plan on the website to keep building."
          : "This account has no plan yet - choose a plan on the website."
    );
    void showTrialWall();
    return;
  }
  if (!sideOwnKey && isFreeModel(codeActive?.model) && !freeHaiku) await refreshFreeHaiku();
  if (!sideOwnKey && freeHourWaiting(codeActive?.model)) {
    const msg = "Free time is not running - press Start to begin a free hour. It runs straight through once started.";
    previewPanel.failRun(request.sessionId, msg);
    const side = previewPanel.chatOf(request.sessionId);
    if (side) showFreeHaikuNotice(side, msg, null);
    return;
  }
  try {
    const hits = sideOwnKey ? [] : limitHits(await api.usageSummary());
    if (hits.length > 0 && !freeHaikuLeft(codeActive?.model)) {
      previewPanel.failRun(
        request.sessionId,
        "Usage limit reached - your AI usage is spent until the window resets."
      );
      showToast("Usage limit reached");
      return;
    }
  } catch {
    /* a failed check must never block the run by itself */
  }
  if (!sideOwnKey) await ensureProviderKey(codeActive?.provider ?? settings?.provider);
  try {
    await api.runAgent({
      sessionId: request.sessionId,
      // An /ask tab runs read-only (Ask mode withholds write, delete and shell tools).
      prompt: request.askOnly ? `${ASK_SIDE_NOTE}${request.prompt}` : request.prompt,
      history: request.history,
      profile: request.askOnly ? "ask" : modePicker.value,
      attachments: request.attachments,
      provider: codeActive?.provider,
      model: codeActive?.model,
      fast: settings?.fastMode ?? false,
      fusion: settings?.fusion ?? false,
      // Whether the free names are on free time; unread leaves it to the engine.
      freeTime: freeHaiku ? freeHaiku.reason === null : undefined,
      scoped: true,
      project,
      // A custom mode's instructions would override Ask's; an /ask tab keeps Ask's.
      ...(request.askOnly ? {} : customModeFields())
    });
  } catch (error) {
    previewPanel.failRun(request.sessionId, String(error));
  }
}

/**
 * Send one pending message into the run that is already working, instead of
 * waiting for it to end. This is steering, not stopping: the message joins the
 * conversation at the model's next step, and nothing the run has already done
 * is rolled back. When nothing is running - the queue can outlive a run that
 * ended with an error - Send means "go now", and the message runs the ordinary
 * way.
 */
async function steerQueued(controller: ChatController, id: string) {
  const item = controller.queue.find((queued) => queued.id === id);
  if (!item || item.sending) return;
  if (item.remote && controller.running) {
    // A phone's message never rides a run the desk started: the steps would
    // escape the approval gate, and the gate is the whole point. It keeps its
    // place in the queue and runs on its own when the reply ends.
    showToast("Phone messages wait for the current reply");
    return;
  }
  if (item.research && controller.running) {
    // A report is a run of its own: steered into the one that is going, it would
    // be read as a plain message. It keeps its place and runs when the reply ends.
    showToast("A report waits for the current reply");
    return;
  }
  if (controller.side === "bridge" && controller.running) {
    showToast("Queued messages send as soon as this reply finishes");
    return;
  }
  if (!controller.running) {
    controller.queue = controller.queue.filter((queued) => queued.id !== id);
    controller.chat.setQueue(controller.queue);
    await submitPrompt(controller, item.text, item.attachments, {
      remote: item.remote,
      swarm: item.swarm,
      research: item.research,
      citationStyle: item.citationStyle
    });
    return;
  }
  item.sending = true;
  controller.chat.setQueue(controller.queue);
  if (controller.side === "chat" && item.attachments.length > 0) controller.readLocal = true;
  let taken = false;
  try {
    taken = await api.steerAgent({
      sessionId: controller.id,
      id: item.id,
      prompt: item.text,
      attachments: item.attachments
    });
  } catch (error) {
    workspace.appendConsole("stderr", String(error));
  }
  if (taken) return;
  // The run could not take it - it ended in the moment between the click and
  // the call, or it already holds its fill. The row goes back to plain waiting,
  // and the queue's own drain picks it up when a run ends.
  item.sending = false;
  controller.chat.setQueue(controller.queue);
  if (!controller.running) void drainQueue(controller);
}

async function drainQueue(controller: ChatController) {
  // The ending run's reply settles first: an own-key send opens its reply with
  // no wait, and that new reply would take the ending event meant for the old.
  await Promise.resolve();
  if (controller.running || controller.queue.length === 0) return;
  // A row that is on its way into a run is left where it is: the run's own
  // hand-back unlocks it just before the ending event that got us here.
  const index = controller.queue.findIndex((item) => !item.sending);
  if (index < 0) return;
  const [next] = controller.queue.splice(index, 1);
  // The row leaves the queue the moment its run starts; submitPrompt puts it in
  // the transcript, so it is never shown in two places at once.
  controller.chat.setQueue(controller.queue);
  if (!next) return;
  const blocked = await submitPrompt(controller, next.text, next.attachments, {
    remote: next.remote,
    quiet: next.quiet,
    swarm: next.swarm,
    research: next.research,
    citationStyle: next.citationStyle
  });
  if (blocked && next.quiet) {
    // A goal's own turn has no sender to hear why it did not start: the phone
    // prompt that began the goal settles with the reason, and anything typed
    // meanwhile goes next.
    remoteFinishCommands(controller.id, false, blocked, true);
    void drainQueue(controller);
  }
}

/** The storage shape of one chat, shared by the disk write and the phone copy. */
function storedThreadFor(controller: ChatController): StoredThread {
  return {
    id: controller.id,
    title: controller.title,
    updatedMs: Date.now(),
    provider: controller.provider,
    model: controller.model,
    compact: controller.compact,
    goal: controller.goal,
    tokens: controller.chat.tokenMeterSnapshot(),
    ...(controller.side === "chat" ? { readLocal: controller.readLocal } : {}),
    ...(controller.side === "bridge"
      ? {
          bridgeFolder: controller.scope,
          bridgeAgent: controller.bridgeAgent,
          bridgeSession: controller.bridgeSession ?? null,
          bridgeSessionAgent: controller.bridgeSessionAgent,
          bridgeSelection: controller.bridgeSelection,
          bridgeCopy: controller.bridgeCopy,
          bridgeMoved: controller.bridgeMoved === true
        }
      : {}),
    ...(controller.side === "chat" && controller.doc && (controller.doc.content.trim() || controller.doc.open)
      ? { doc: controller.doc }
      : {}),
    // snapshotForStorage already returns the storage shape - timings included,
    // which is what keeps the "Thought for Xs" row honest across restarts.
    messages: controller.chat.snapshotForStorage()
  };
}

async function persistThread(controller: ChatController, immediate = false) {
  if (controller.ephemeral) return;
  const stored = storedThreadFor(controller);
  const scope = controller.scope;
  try {
    await api.saveThread(scope, stored as any, sideArg(controller.side));
    controller.persisted = true;
    // A chat started inside a group joins it once it has a file to flag.
    const group = newChatGroups.get(controller.id);
    if (group && chatGroups.some((entry) => entry.id === group)) {
      await api.setThreadFlags(null, controller.id, { group }, "chat").then(
        () => newChatGroups.delete(controller.id),
        () => undefined
      );
    }
    await refreshThreads(controller.side);
    // A chat working in the background for another project: its group in
    // the tree picks up the new title.
    if (controller.side === "code" && scope !== project) sidebar.refreshProjectChats(scope);
  } catch {
    /* persistence is best-effort */
  }
  // Chat-side chats sync to the phone under CHAT_REMOTE_SCOPE (except ephemeral
  // private chats); only Code-side chats go to the Chrome panel.
  if (publishesToPhone(controller.side, controller.ephemeral)) {
    // The phone's copy follows the disk: a chat the desk just saved is a chat
    // the phone can read, with the same work trail and live thumbnails for the
    // images it may have sent.
    remotePublishThread(
      controller.side === "code" ? scope : phoneScope(controller),
      stored,
      controller.chat.attachmentPreviews(),
      immediate
    );
  }
  if (publishes(controller.side)) publishToChrome(controller, immediate);
}

/** The scope a chat is filed under on the phone: Chat and Bridge get their own. */
function phoneScope(controller: ChatController): string | null {
  if (controller.side === "chat") return CHAT_REMOTE_SCOPE;
  if (controller.side === "bridge") return `${BRIDGE_REMOTE_PREFIX}${controller.scope ?? ""}`;
  return controller.scope;
}

/** The same copy for the Chrome panel, when it has this chat open. */
function publishToChrome(controller: ChatController, immediate = false): void {
  if (!publishes(controller.side)) return;
  chromePanelPublish(
    controller.id,
    () => ({ scope: controller.scope, running: controller.running, stored: storedThreadFor(controller) }),
    immediate
  );
}

/**
 * The events that change what a phone can see happen - a card appears, a tool
 * lands, a helper ends. Each one republishes the chat at once (one write per
 * gap at most), so the phone's live marks stop when the desk's do instead of
 * waiting for the next save timer.
 */
const PHONE_STEP_KINDS = new Set([
  "tool_call",
  "tool_result",
  "subagent_start",
  "subagent_end",
  "notice",
  "steered",
  "compacted"
]);

function publishThreadNow(controller: ChatController): void {
  if (!publishesToPhone(controller.side, controller.ephemeral)) return;
  // The snapshot waits for the gap: a step lands several of these in a row,
  // and each one used to build the whole transcript only to throw it away
  // when the next arrived. A long chat is megabytes - that is the desk's main
  // thread paying for a picture the phone never sees.
  remotePublishThreadLazy(
    controller.id,
    phoneScope(controller),
    () => ({
      stored: storedThreadFor(controller),
      previews: controller.chat.attachmentPreviews()
    })
  );
}

/**
 * Save progress while a reply streams. Without this, a crash or a forced quit
 * mid-run would lose the whole exchange, since the thread is only written when
 * the run finishes.
 */
function schedulePersist(controller: ChatController) {
  if (controller.ephemeral) return;
  if (controller.persistTimer !== undefined) return;
  controller.persistTimer = window.setTimeout(() => {
    controller.persistTimer = undefined;
    void persistThread(controller);
  }, 2_500);
}

function cancelScheduledPersist(controller: ChatController) {
  if (controller.persistTimer === undefined) return;
  window.clearTimeout(controller.persistTimer);
  controller.persistTimer = undefined;
}

/**
 * Keep the chats already on screen in the order they are shown, folding the
 * fresh titles in place. While a reply streams the chat is saved every couple
 * of seconds, and letting each save float that chat to the top made two
 * working chats trade places over and over. New chats still take the top; the
 * list settles into recency order the moment the last run ends.
 */
function holdThreadOrder(fresh: ThreadMeta[], shown: ThreadMeta[]): ThreadMeta[] {
  const byId = new Map(fresh.map((thread) => [thread.id, thread]));
  const held = shown
    .map((thread) => byId.get(thread.id))
    .filter((thread): thread is ThreadMeta => thread !== undefined);
  const listed = new Set(held.map((thread) => thread.id));
  return [...fresh.filter((thread) => !listed.has(thread.id)), ...held];
}

/** Read one side's chat list again: the open project's (Code), or the Chat side's own. */
async function refreshThreads(which: Side = "code") {
  // A failed listing must not read as "no chats": the sidebar would go blank
  // while every chat is still on disk, and a streaming save refreshes this
  // every couple of seconds.
  const fresh = await api.listThreads(which === "code" ? project : null, sideArg(which)).catch(() => null);
  if (!fresh) return;
  if (which === "chat") chatThreads = anyRunning() ? holdThreadOrder(fresh, chatThreads) : fresh;
  else if (which === "bridge") bridgeThreads = anyRunning() ? holdThreadOrder(fresh, bridgeThreads) : fresh;
  else threads = anyRunning() ? holdThreadOrder(fresh, threads) : fresh;
  syncSidebar();
}

// ── The Chat / Code toggle ──────────────────────────────────────────────────

/**
 * Lay the window out for the side on screen. Chat is the plain conversation:
 * no CLI beside it and no right panel; Code is the app as it always was.
 */
function showSide() {
  sidebar.setSide(side);
  appShell.classList.toggle("app-chat-side", side === "chat");
  appShell.classList.toggle("app-bridge-side", side === "bridge");
  if (side === "bridge") void refreshBridgeAgents();
  workspace.setBridgeSide(side === "bridge");
  previewPanel.setBridgeSide(side === "bridge");
  docEditor.setSideVisible(side === "chat");
  if (side === "chat") {
    main.classList.remove("cli-mode", "split-mode");
    terminalPanel.toggle(false);
    devinPanel.toggle(false);
    previewPanel.setSideHidden(true);
    syncPanelState();
    window.dispatchEvent(new Event("resize"));
    return;
  }
  previewPanel.setSideHidden(false);
  if (side === "bridge") {
    // Its top bar has no view switch: Bridge is always the plain chat view.
    // The Code side's chosen view is kept for when it comes back.
    main.classList.remove("cli-mode", "split-mode");
    terminalPanel.toggle(false);
    devinPanel.toggle(false);
    syncPanelState();
    window.dispatchEvent(new Event("resize"));
    return;
  }
  setViewMode(viewMode);
  syncPanelState();
}

/** Make `next` the side on screen, without choosing its chat. */
function enterSide(next: Side) {
  if (next === side) return;
  // A chat still being read for the side being left must not land on this one.
  loadToken++;
  // A split belongs to its side: it folds back to one chat before the side changes.
  exitSplit();
  compareAgent = null;
  switchLog.length = 0;
  sidebar.groups.closeView();
  side = next;
  saveSide(localStore(), next);
  showSide();
}

/** The toggle: each side opens the chat it last had open, or a new one. */
async function switchSide(next: Side) {
  if (next === side) return;
  const target = lastOpen[next];
  enterSide(next);
  await refreshThreads(next);
  // Toggled back while the list was read: the later click wins.
  if (side !== next) return;
  const known = target ? controllers.get(target) : undefined;
  if (known) {
    loadToken++;
    showController(known);
    discardEmptyDrafts(known.id);
    return;
  }
  const listed = target && listFor(next).some((thread) => thread.id === target);
  if (target && listed) await loadThread(target, next);
  // A chat that could not be read leaves the other side's on screen: start fresh.
  if (active?.side !== next) startNewThread();
}

/**
 * The chat a Code-only prompt goes to (computer use, skills, the tour, the
 * preview pane): the Code side's chat on screen, switching to the Code side
 * first, as the toggle does, when the Chat side is up.
 */
async function codeChat(): Promise<ChatController | null> {
  if (side === "chat") await switchSide("code");
  return active?.side === "code" ? active : null;
}

// ── Juggling many sessions: offer to split them side by side ───────────────
// When a client flips between sessions in a short window - and doubles back to
// one - a nudge above the chatbox offers to show two of them at once.
const SWITCH_WINDOW_MS = 30_000;
const SWITCHES_TO_NUDGE = 4;
const NUDGE_SNOOZE_MS = 10 * 60_000;
const switchLog: { id: string; side: Side; at: number }[] = [];
let nudgeSnoozedUntil = 0;
function noteSessionSwitch(toId: string) {
  const now = Date.now();
  const currentSide = active?.side ?? side;
  switchLog.push({ id: toId, side: currentSide, at: now });
  while (switchLog.length && now - switchLog[0].at > SWITCH_WINDOW_MS) switchLog.shift();
  if (splitIds.length || now < nudgeSnoozedUntil || !active) return;
  const recent = switchLog.filter((entry) => entry.side === active!.side && now - entry.at <= SWITCH_WINDOW_MS);
  const distinct = new Set(recent.map((entry) => entry.id));
  const revisited = recent.length !== distinct.size;
  const jugglingHard = recent.length >= SWITCHES_TO_NUDGE && distinct.size >= 2 && revisited;
  if (!jugglingHard) return;
  // The two to pair: the one on screen and the most recent other session.
  const otherId = [...recent].reverse().find((entry) => entry.id !== active!.id)?.id;
  if (!otherId) return;
  showSplitNudge({
    composer: active.chat.composerBox,
    // The other chat may be from the project open before this one: split it in its own.
    onSplit: () => void openInSplit(otherId, undefined, controllers.has(otherId) ? controllers.get(otherId)!.scope : project),
    onDismiss: () => {
      nudgeSnoozedUntil = Date.now() + NUDGE_SNOOZE_MS;
      switchLog.length = 0;
    }
  });
}

/** Most sessions split view tiles at once. */
const SPLIT_MAX = 4;
/** The space between panes, in pixels; the resize bars sit in it. */
const SPLIT_GAP = 8;
/** The smallest a pane may be dragged to, in pixels. */
const SPLIT_MIN_WIDTH = 300;
const SPLIT_MIN_HEIGHT = 200;

/** Which side of a pane a dragged session lands on. */
type SplitEdge = "left" | "right" | "top" | "bottom";
/** One session's pane. */
type SplitLeaf = { id: string };
/** Two parts side by side ("row") or stacked ("col"); `ratio` is the first part's share. */
type SplitBranch = { axis: "row" | "col"; a: SplitNode; b: SplitNode; ratio: number };
type SplitNode = SplitLeaf | SplitBranch;
/** A part of the chat column, in fractions of its width and height. */
type SplitBox = { x: number; y: number; w: number; h: number };

const isSplitLeaf = (node: SplitNode): node is SplitLeaf => "id" in node;
const splitLeafIds = (node: SplitNode): string[] =>
  isSplitLeaf(node) ? [node.id] : [...splitLeafIds(node.a), ...splitLeafIds(node.b)];

/**
 * The layout of the tiled sessions, or null when not split. Every drop splits
 * one pane in two, so the layout is a tree; the focused session is `active`,
 * and it is always one of the leaves while split.
 */
let splitTree: SplitNode | null = null;
/** The tree's sessions in reading order (left to right, top to bottom). */
let splitIds: string[] = [];
/** Each tiled session's pane (title, ✕ and its chat), by session id. */
const splitPanes = new Map<string, HTMLElement>();
/** The resize bar between the two parts of each branch, and where the branch sits. */
const splitBars = new Map<SplitBranch, HTMLElement>();
const splitBoxes = new Map<SplitBranch, SplitBox>();
/** The copy of its own model and mode pickers an unfocused pane shows, by session id. */
const pickerFaces = new Map<string, HTMLElement[]>();

/**
 * `node` with the leaf `id` replaced by what `swap` returns; null drops the
 * leaf and its sibling takes the whole branch. Branches are kept, not copied,
 * so their ratios and resize bars survive.
 */
function mapSplitLeaf(node: SplitNode, id: string, swap: (leaf: SplitLeaf) => SplitNode | null): SplitNode | null {
  if (isSplitLeaf(node)) return node.id === id ? swap(node) : node;
  const a = mapSplitLeaf(node.a, id, swap);
  const b = mapSplitLeaf(node.b, id, swap);
  if (!a || !b) return a ?? b;
  node.a = a;
  node.b = b;
  return node;
}

/** The mode a chat runs and shows: its own, once it has been in a split or picked one, else the default. */
function modeOf(controller: ChatController): AgentMode {
  return controller.mode ?? settings?.agentMode ?? "none";
}

/**
 * Tile `id` beside the sessions on screen, up to SPLIT_MAX, and focus it. The
 * drop says which pane it splits and on which side; without one (the menu, the
 * nudge) the focused pane splits along its longer side. A session already
 * tiled (or the one on screen) just takes the focus. `scope` is the session's
 * own project: one from another workspace is read from there and keeps
 * working there, beside the open project's.
 */
async function openInSplit(id: string, where?: { target: string; edge: SplitEdge }, scope: string | null = project) {
  // Split view tiles Code sessions, or Bridge chats with each other; never a Chat-side chat.
  if (!active || active.side === "chat" || threadSide(id) === "chat") return;
  const which = active.side;
  if (active.id === id || splitIds.includes(id)) {
    const shown = controllers.get(id);
    if (shown && splitTree) focusPane(shown, true);
    return;
  }
  if (splitIds.length >= SPLIT_MAX) {
    showToast(`Split view holds ${SPLIT_MAX} sessions - close one first.`);
    return;
  }
  let added: ChatController;
  try {
    added = await storedController(scope, id, which);
  } catch {
    showToast("Could not open that session to split.", true);
    return;
  }
  // The screen may have changed during the load above: never tile a session
  // twice, never against itself, and never past the limit.
  if (!active || active.id === added.id || splitIds.includes(added.id) || splitIds.length >= SPLIT_MAX) return;
  // The side changed while the chat was read: a pane never mixes the sides.
  if (active.side !== added.side) return;
  if (!splitTree) {
    // The single view's chat moves into the first pane.
    active.chat.saveScroll();
    active.chat.node.remove();
    splitTree = { id: active.id };
  }
  const shown = splitLeafIds(splitTree);
  const target = where && shown.includes(where.target) ? where.target : active.id;
  let edge: SplitEdge | null = where && where.target === target ? where.edge : null;
  if (!edge) {
    const box = splitPanes.get(target)?.getBoundingClientRect() ?? chatColumn.getBoundingClientRect();
    edge = box.width >= box.height ? "right" : "bottom";
  }
  const leaf: SplitLeaf = { id: added.id };
  const side = edge;
  splitTree = mapSplitLeaf(splitTree, target, (old) => ({
    axis: side === "left" || side === "right" ? "row" : "col",
    a: side === "left" || side === "top" ? leaf : old,
    b: side === "left" || side === "top" ? old : leaf,
    ratio: 0.5
  }));
  switchLog.length = 0;
  hideSplitNudge();
  layoutSplit();
  focusPane(added, true);
}

/**
 * Put the panes on screen as `splitTree` says: drop the ones no longer in it,
 * build the new ones and a resize bar for every branch, then place them all.
 * Panes are placed by position, never moved in the page (a move would rewind
 * a transcript), so a pane that stays keeps its scroll offset.
 */
function layoutSplit() {
  splitIds = splitTree ? splitLeafIds(splitTree) : [];
  for (const [id, pane] of splitPanes) {
    if (splitIds.includes(id)) continue;
    const controller = controllers.get(id);
    if (controller) dropPickerFaces(controller);
    controller?.chat.saveScroll();
    controller?.chat.node.classList.remove("chat-side");
    controller?.chat.node.remove();
    pane.remove();
    splitPanes.delete(id);
  }
  const fresh: ChatController[] = [];
  for (const id of splitIds) {
    const controller = controllers.get(id);
    if (!controller || splitPanes.has(id)) continue;
    // A tiled chat keeps its own mode from here on, whatever the other panes pick.
    controller.mode ??= settings?.agentMode ?? "none";
    const pane = buildPane(controller);
    splitPanes.set(id, pane);
    chatColumn.appendChild(pane);
    fresh.push(controller);
  }
  for (const bar of splitBars.values()) bar.remove();
  splitBars.clear();
  splitBoxes.clear();
  const addBars = (node: SplitNode) => {
    if (isSplitLeaf(node)) return;
    const bar = buildBar(node);
    splitBars.set(node, bar);
    chatColumn.appendChild(bar);
    addBars(node.a);
    addBars(node.b);
  };
  if (splitTree) addBars(splitTree);
  chatColumn.classList.toggle("is-split", splitIds.length > 0);
  placeSplit();
  // Now that the new panes have a size, show where each session was.
  for (const controller of fresh) controller.chat.resumeScroll();
  syncPaneTitles();
}

/** Size and place every pane and resize bar from the tree (on every bar drag, too). */
function placeSplit() {
  const half = SPLIT_GAP / 2;
  const at = (fraction: number, offset: number) => `calc(${fraction * 100}% + ${offset}px)`;
  const walk = (node: SplitNode, box: SplitBox) => {
    if (isSplitLeaf(node)) {
      const pane = splitPanes.get(node.id);
      if (!pane) return;
      pane.style.left = at(box.x, half);
      pane.style.top = at(box.y, half);
      pane.style.width = at(box.w, -SPLIT_GAP);
      pane.style.height = at(box.h, -SPLIT_GAP);
      return;
    }
    splitBoxes.set(node, box);
    const row = node.axis === "row";
    const first: SplitBox = row ? { ...box, w: box.w * node.ratio } : { ...box, h: box.h * node.ratio };
    const second: SplitBox = row
      ? { ...box, x: box.x + first.w, w: box.w - first.w }
      : { ...box, y: box.y + first.h, h: box.h - first.h };
    const bar = splitBars.get(node);
    if (bar) {
      bar.style.left = row ? at(second.x, -half) : at(box.x, 0);
      bar.style.top = row ? at(box.y, 0) : at(second.y, -half);
      bar.style.width = row ? `${SPLIT_GAP}px` : at(box.w, 0);
      bar.style.height = row ? at(box.h, 0) : `${SPLIT_GAP}px`;
    }
    walk(node.a, first);
    walk(node.b, second);
  };
  if (splitTree) walk(splitTree, { x: 0, y: 0, w: 1, h: 1 });
}

/** The bar between a branch's two parts: drag it to resize them, double-click to even them out. */
function buildBar(node: SplitBranch): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "split-bar";
  bar.dataset["axis"] = node.axis;
  bar.title = "Drag to resize · double-click to even out";
  bar.addEventListener("dblclick", () => {
    node.ratio = 0.5;
    placeSplit();
  });
  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    bar.setPointerCapture(event.pointerId);
    bar.classList.add("dragging");
    document.body.classList.add("split-resizing");
    document.body.dataset["splitAxis"] = node.axis;
    const move = (moved: PointerEvent) => {
      const column = chatColumn.getBoundingClientRect();
      const box = splitBoxes.get(node);
      if (!box) return;
      const row = node.axis === "row";
      const span = row ? box.w * column.width : box.h * column.height;
      const offset = row
        ? moved.clientX - column.left - box.x * column.width
        : moved.clientY - column.top - box.y * column.height;
      // Neither part may go under its minimum, nor past half when the branch is too small for both.
      const least = Math.min(0.5, (row ? SPLIT_MIN_WIDTH : SPLIT_MIN_HEIGHT) / span);
      node.ratio = Math.min(1 - least, Math.max(least, offset / span));
      placeSplit();
    };
    const done = () => {
      bar.classList.remove("dragging");
      document.body.classList.remove("split-resizing");
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", done);
      bar.removeEventListener("pointercancel", done);
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", done);
    bar.addEventListener("pointercancel", done);
  });
  return bar;
}

/** One tiled session: a slim head with its project, its title and ✕, then its chat. */
function buildPane(controller: ChatController): HTMLElement {
  const pane = document.createElement("div");
  pane.className = "split-pane";
  const head = document.createElement("div");
  head.className = "split-pane-head";
  const text = document.createElement("div");
  text.className = "split-pane-text";
  const where = document.createElement("span");
  where.className = "split-pane-project";
  where.append(icon("folder", 12), document.createElement("span"));
  const title = document.createElement("span");
  title.className = "split-pane-title";
  text.append(where, title);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "split-pane-close";
  close.title = "Close pane";
  close.setAttribute("aria-label", "Close pane");
  close.textContent = "✕";
  close.addEventListener("click", () => closePane(controller.id));
  head.append(text, close);
  controller.chat.node.classList.add("chat-side");
  pane.append(head, controller.chat.node);
  // Clicking or tabbing into a pane makes it the focused one. Its ✕ only
  // closes, and a picker copy focuses on its own click (see leavePickerFaces).
  const take = (event: Event) => {
    if ((event.target as Element | null)?.closest(".split-pane-close, .picker-face")) return;
    if (active !== controller) focusPane(controller);
  };
  pane.addEventListener("pointerdown", take);
  pane.addEventListener("focusin", take);
  return pane;
}

/**
 * Before the pickers move to another pane, leave a copy of them in this one:
 * its own model and mode stay on its composer, and a click on the copy focuses
 * the pane and opens that picker there.
 */
function leavePickerFaces(controller: ChatController) {
  dropPickerFaces(controller);
  // A Bridge pane keeps a copy of the agent pill, the approval level and Usage.
  const pickers =
    controller.side === "bridge"
      ? [
          { kind: "bridge" as const, real: bridgePicker.node, open: () => bridgePicker.openMenu() },
          { kind: "mode" as const, real: modePicker.node, open: () => modePicker.openMenu() },
          { kind: "usage" as const, real: usageButton(), open: () => usageButton().click() }
        ]
      : [
          { kind: "model" as const, real: modelPicker.node, open: () => modelPicker.openMenu() },
          { kind: "mode" as const, real: modePicker.node, open: () => modePicker.openMenu() }
        ];
  const faces = pickers.map(({ kind, real, open }) => {
    const face = real.cloneNode(true) as HTMLElement;
    face.classList.remove("open");
    face.classList.add("picker-face");
    face.dataset["pickerKind"] = kind;
    face.removeAttribute("id");
    syncPickerFaceContent(face, kind, controller);
    face.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusPane(controller);
      open();
    });
    controller.chat.mountControls(face);
    return face;
  });
  pickerFaces.set(controller.id, faces);
}

function syncPickerFaceContent(face: HTMLElement, kind: string, controller: ChatController) {
  if (kind === "bridge" && controller.side === "bridge") {
    const agent = bridgeAgentOf(controller);
    const models = agent ? bridgeModels.get(agent.id) ?? [] : [];
    const sel =
      controller.bridgeSelection ??
      (agent ? loadBridgeSelectionFor(localStore(), agent.id) : loadBridgeSelection(localStore()));
    const markEl = face.querySelector<HTMLElement>(".bridge-pill-mark");
    if (markEl) markEl.replaceChildren(bridgeMark(agent?.driver ?? agent?.id ?? null, 13));
    const nameEl = face.querySelector<HTMLElement>(".model-pill-name");
    if (nameEl) {
      nameEl.textContent = agent
        ? `${agent.name} · ${selectionLabel(models, fitSelection(models, sel))}`
        : bridgeAgents.length
          ? "Pick an agent"
          : "No agent found";
    }
    return;
  }
  if (kind === "mode") {
    const template = modePicker.node.cloneNode(true) as HTMLElement;
    face.replaceChildren(...Array.from(template.childNodes));
  }
}

function syncSplitPickerFaces() {
  for (const [id, faces] of pickerFaces.entries()) {
    const controller = controllers.get(id);
    if (!controller) continue;
    for (const face of faces) {
      syncPickerFaceContent(face, face.dataset["pickerKind"] ?? "", controller);
    }
  }
}

function dropPickerFaces(controller: ChatController) {
  for (const face of pickerFaces.get(controller.id) ?? []) face.remove();
  pickerFaces.delete(controller.id);
}

/** Make a tiled session the focused one: the pickers, the preview pane and the sidebar follow it. */
function focusPane(controller: ChatController, moveCaret = false) {
  if (active !== controller) {
    if (active && splitIds.includes(active.id)) leavePickerFaces(active);
    dropPickerFaces(controller);
    active = controller;
    takeControls(controller);
    syncSidebar();
  }
  for (const [id, pane] of splitPanes) pane.classList.toggle("focused", id === controller.id);
  if (moveCaret) controller.chat.focusInput();
}

/** The pane heads follow renames and fresh titles; each names its project, as panes can come from several. */
function syncPaneTitles() {
  for (const [id, pane] of splitPanes) {
    const chat = controllers.get(id);
    const title = chat?.title || "New chat";
    const folder = chat?.scope?.split(/[\\/]/).filter(Boolean).pop() || "No project";
    const titleNode = pane.querySelector(".split-pane-title");
    const folderNode = pane.querySelector(".split-pane-project > span");
    if (titleNode) titleNode.textContent = title;
    if (folderNode) folderNode.textContent = folder;
    pane.querySelector(".split-pane-head")?.setAttribute("title", `${title}\n${chat?.scope || "No project"}`);
  }
}

/** Take one session off the screen; its sibling takes its space, and the last one left is the single view. */
function closePane(id: string) {
  if (!splitTree || !splitIds.includes(id)) return;
  const at = splitIds.indexOf(id);
  const rest = mapSplitLeaf(splitTree, id, () => null);
  if (!rest || isSplitLeaf(rest)) {
    exitSplit(rest?.id);
    return;
  }
  splitTree = rest;
  layoutSplit();
  const next = active?.id === id ? controllers.get(splitIds[Math.min(at, splitIds.length - 1)]) : null;
  if (next) focusPane(next, true);
}

/** Back to one session on screen: `keepId`, else the focused one, else the first. */
function exitSplit(keepId?: string) {
  if (!splitTree) return;
  const ids = splitLeafIds(splitTree);
  const keepAt = keepId ?? (active && ids.includes(active.id) ? active.id : ids[0]);
  const keep = controllers.get(keepAt);
  splitTree = null;
  layoutSplit();
  if (!keep) return;
  chatColumn.appendChild(keep.chat.node);
  keep.chat.resumeScroll();
  if (keep !== active) {
    active = keep;
    takeControls(keep);
    syncSidebar();
  }
}

// A session row dragged from the sidebar onto the chat opens beside it: the
// pane under the pointer lights up the half nearest the pointer, and the drop
// splits that pane there - left, right, above or below.
const splitDropPreview = document.createElement("div");
splitDropPreview.className = "split-drop-preview";
const isSessionDrag = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes(SESSION_DRAG);

/** The pane under a dragged session and the side of it nearest the pointer. */
function splitDropAt(event: DragEvent): { target: string; edge: SplitEdge; rect: DOMRect } | null {
  const panes: [string, HTMLElement][] = splitTree
    ? [...splitPanes.entries()]
    : active
      ? [[active.id, active.chat.node]]
      : [];
  for (const [target, el] of panes) {
    const rect = el.getBoundingClientRect();
    if (!rect.width || event.clientX < rect.left || event.clientX > rect.right) continue;
    if (event.clientY < rect.top || event.clientY > rect.bottom) continue;
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    const sides: [SplitEdge, number][] = [["left", x], ["right", 1 - x], ["top", y], ["bottom", 1 - y]];
    const edge = sides.reduce((near, side) => (side[1] < near[1] ? side : near))[0];
    return { target, edge, rect };
  }
  return null;
}

function hideSplitDrop() {
  splitDropPreview.remove();
}

chatColumn.addEventListener("dragover", (event) => {
  if (!isSessionDrag(event)) return;
  const spot = splitDropAt(event);
  if (!spot) {
    hideSplitDrop();
    return;
  }
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  const column = chatColumn.getBoundingClientRect();
  const { rect, edge } = spot;
  const wide = edge === "left" || edge === "right";
  splitDropPreview.style.left = `${rect.left - column.left + (edge === "right" ? rect.width / 2 : 0)}px`;
  splitDropPreview.style.top = `${rect.top - column.top + (edge === "bottom" ? rect.height / 2 : 0)}px`;
  splitDropPreview.style.width = `${wide ? rect.width / 2 : rect.width}px`;
  splitDropPreview.style.height = `${wide ? rect.height : rect.height / 2}px`;
  if (!splitDropPreview.isConnected) chatColumn.appendChild(splitDropPreview);
});
chatColumn.addEventListener("dragleave", (event) => {
  if (event.relatedTarget && chatColumn.contains(event.relatedTarget as Node)) return;
  hideSplitDrop();
});
chatColumn.addEventListener("drop", (event) => {
  hideSplitDrop();
  if (!isSessionDrag(event)) return;
  let dragged: { id?: unknown; path?: unknown } = {};
  try {
    dragged = JSON.parse(event.dataTransfer?.getData(SESSION_DRAG) ?? "");
  } catch {
    /* not a sidebar session row */
  }
  const spot = splitDropAt(event);
  if (typeof dragged.id !== "string" || !spot) return;
  event.preventDefault();
  void openInSplit(dragged.id, spot, typeof dragged.path === "string" ? dragged.path : null);
});
document.addEventListener("dragend", hideSplitDrop);

// Alt+Up / Alt+Down move the focus between the panes of a split.
document.addEventListener("keydown", (event) => {
  if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
  if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || splitIds.length < 2 || !active) return;
  event.preventDefault();
  const step = event.key === "ArrowDown" ? 1 : -1;
  const at = splitIds.indexOf(active.id);
  const next = controllers.get(splitIds[(at + step + splitIds.length) % splitIds.length]);
  if (next) focusPane(next, true);
});

/** The newest thread-open wins; an older disk read must never overtake it. */
let loadToken = 0;

/** Saved chats being read from disk, so two opens of one chat share one controller. */
const threadReads = new Map<string, Promise<ChatController>>();

/**
 * The controller for a saved chat, read from `scope` when it is not open yet.
 * The scope is the caller's, fixed before the read: the open project can
 * change while the disk is read, and the chat must stay with its own.
 */
function storedController(scope: string | null, id: string, which: Side = "code"): Promise<ChatController> {
  const known = controllers.get(id);
  if (known) return Promise.resolve(known);
  let read = threadReads.get(id);
  if (!read) {
    read = api
      .loadThread(scope, id, sideArg(which))
      .then((stored) => {
        // The chat may have been made some other way while the disk was read.
        const opened = controllers.get(id);
        if (opened) return opened;
        const controller = createController({
          id: stored.id,
          title: stored.title,
          updatedMs: stored.updatedMs,
          provider: stored.provider,
          model: stored.model,
          persisted: true,
          compact: stored.compact,
          goal: stored.goal,
          scope: which === "bridge" ? (stored.bridgeFolder ?? null) : scope,
          side: which,
          readLocal: stored.readLocal === true,
          doc: which === "chat" ? stored.doc : undefined,
          ...(which === "bridge"
            ? {
                bridgeAgent: stored.bridgeAgent,
                bridgeSession: stored.bridgeSession ?? null,
                // Chats saved before this was kept: the agent they were saved with ran them.
                bridgeSessionAgent: stored.bridgeSessionAgent ?? (stored.messages?.length ? stored.bridgeAgent : undefined),
                bridgeSelection: stored.bridgeSelection,
                bridgeCopy: stored.bridgeCopy,
                bridgeMoved: stored.bridgeMoved === true
              }
            : {})
        });
        controller.chat.restore((stored.messages ?? []) as ChatMessageView[]);
        restoreTokenMeter(controller, stored.tokens);
        return controller;
      })
      .finally(() => threadReads.delete(id));
    threadReads.set(id, read);
  }
  return read;
}

function startNewThread(opts: { ephemeral?: boolean } = {}) {
  // While split, the new chat takes the focused pane (see showController).
  // A chat still being read from disk must not replace this one when it lands.
  loadToken++;
  const ephemeral = opts.ephemeral === true && side === "chat";
  const controller = createController({ side, ephemeral });
  showController(controller);
  // Every fresh chat while signed out opens on the sign-in card.
  if (authResolved && !signedIn) showLoginNotice(controller);
  discardEmptyDrafts(controller.id);
  return controller;
}

/** The last unsent new chat on this side and scope that still holds typed words. */
function heldDraft(scope: string | null): ChatController | undefined {
  return [...controllers.values()]
    .filter(
      (c) =>
        c !== active &&
        !c.persisted &&
        !c.ephemeral &&
        c.side === side &&
        c.scope === scope &&
        !splitIds.includes(c.id) &&
        c.chat.hasDraft() &&
        c.chat.snapshotForStorage().length === 0
    )
    .pop();
}

/** Put a kept draft chat back on screen. */
function showHeldDraft(held: ChatController) {
  loadToken++;
  showController(held);
  discardEmptyDrafts(held.id);
  held.chat.focusInput();
}

/** "New chat": back to the last unsent new chat here that still holds typed words, else a fresh one. */
function openNewChat() {
  const held = heldDraft(side === "chat" ? null : project);
  if (held) showHeldDraft(held);
  else startNewThread();
}

async function loadThread(id: string, which: Side = side) {
  if (active?.id === id) return;
  // While split, the session opened takes the focused pane's place, and one
  // already tiled just takes the focus (see showController).
  // Moving off one open session onto another feeds the juggling nudge.
  const wasSwitching = Boolean(active);
  const token = ++loadToken;
  let controller = controllers.get(id);
  if (!controller) {
    try {
      controller = await storedController(which === "code" ? project : null, id, which);
    } catch {
      workspace.appendConsole("stderr", "Could not open that chat.");
      return;
    }
    // The user may have clicked another chat while this read was in flight;
    // whichever chat they asked for last is the one that goes on screen.
    if (token !== loadToken) return;
  }
  showController(controller);
  if (wasSwitching && controller.side !== "chat") noteSessionSwitch(controller.id);
  discardEmptyDrafts(id);
  void api
    .runActive(controller.id)
    .then((alive) => {
      if (alive && !controller.running) {
        controller.running = true;
        controller.chat.setRunning(true);
        syncSidebar();
      }
    })
    .catch(() => {});
}

async function deleteThread(id: string) {
  const controller = controllers.get(id);
  const which = threadSide(id);
  let hasCopy = Boolean(controller?.bridgeCopy);
  if (!hasCopy && which === "bridge") {
    hasCopy = Boolean(await api.bridgeCopyStatus(id).catch(() => null));
  }
  // The trash icon only starts the question; nothing is removed until the
  // user answers it. Enter alone cancels, so a stray keypress cannot delete.
  const confirmed = await confirmAction({
    title: "Delete this chat?",
    message: controller
      ? `“${controller.title}” and all its messages will be gone.${hasCopy ? " So will its separate copy, with any changes you did not keep." : ""} This can't be undone.`
      : `This chat and all its messages will be gone.${hasCopy ? " So will its separate copy, with any changes you did not keep." : ""} This can't be undone.`,
    confirmLabel: "Delete chat"
  });
  if (!confirmed) return;
  await removeThread(id);
}

/** Delete a chat the user already agreed to delete: its pane, its run, its file. */
async function removeThread(id: string, refresh = true) {
  const controller = controllers.get(id);
  const which = threadSide(id);
  if (controller) {
    controller.bridgeSendCancelled = true;
    controller.sendSeq = (controller.sendSeq ?? 0) + 1;
    controller.starting = false;
  }
  // Deleting a tiled session closes its pane first.
  closePane(id);
  // A deleted chat must not keep working: its run would have nowhere to report.
  if (controller?.running) await api.stopAgent(id).catch(() => {});
  if (which === "bridge") {
    await api.bridgeClose(id);
    await api.bridgeCopyDiscard(id, true).catch(() => {});
  }
  await api.deleteThread(which === "code" ? project : null, id, sideArg(which)).catch(() => {});
  if (controller) {
    cancelScheduledPersist(controller);
    controller.chat.dispose();
    controller.chat.node.remove();
    controllers.delete(id);
  }
  doneChats.delete(id);
  if (active?.id === id) startNewThread();
  if (!refresh) return;
  await refreshThreads(which);
  void remoteSyncThreadList(remoteScopeList());
}

/** The account menu (the name and plan at the bottom of the sidebar). */
function accountAction(action: AccountAction) {
  if (action === "settings") settingsPanel.open();
  else if (action === "usage") settingsPanel.open("account");
  else if (action === "plan") void api.openExternal("https://hormachuelos.com/account").catch(() => {});
  else if (action === "boosting") openBoosting();
  else if (action === "balance") openBalancePanel();
  else if (action === "whatsNew") void api.openExternal("https://hormachuelos.com/changelog").catch(() => {});
  else if (action === "feedback") openFeedbackBox();
  else void logOut();
}

/** The Chat side's Archived folder: delete every chat in it, after one question. */
async function deleteArchivedChats(ids: string[]) {
  if (!ids.length) return;
  // The archive folder is on the Chat or the Bridge side: that side's list reads again.
  const which = side === "bridge" ? "bridge" : "chat";
  let copyNote = "";
  if (which === "bridge") {
    const checks = await Promise.all(ids.map((id) => api.bridgeCopyStatus(id).then(() => true, () => false)));
    const copies = checks.filter(Boolean).length;
    if (copies > 0) copyNote = ` (${copies} ${copies === 1 ? "has" : "have"} separate copies whose unkept changes will be lost.)`;
  }
  const count = ids.length === 1 ? "this archived chat" : `all ${ids.length} archived chats`;
  const confirmed = await confirmAction({
    title: ids.length === 1 ? "Delete the archived chat?" : `Delete ${ids.length} archived chats?`,
    message: `${count[0].toUpperCase()}${count.slice(1)} and their messages will be gone.${copyNote} This can't be undone.`,
    confirmLabel: "Delete all"
  });
  if (!confirmed) return;
  for (const id of ids) await removeThread(id, false);
  await refreshThreads(which);
  void remoteSyncThreadList(remoteScopeList());
}

/** A sidebar action on one chat - pin, archive, fork or delete - in any workspace. */
async function threadAction(path: string | null, id: string, action: ThreadAction) {
  // A Chat-side chat lives in the Chat side's own list, never a project's.
  const which = threadSide(id);
  if (which === "chat") return chatThreadAction(id, action);
  if (which === "bridge") return bridgeThreadAction(id, action);
  const here = (path ?? null) === (project ?? null);
  try {
    // A session from another workspace splits in beside this one's, in its own project.
    if (action === "split") {
      await openInSplit(id, undefined, path ?? null);
      return;
    }
    if (action === "delete") {
      if (here) {
        await deleteThread(id);
      } else {
        const confirmed = await confirmAction({
          title: "Delete this chat?",
          message: "This chat and all its messages will be gone. This can't be undone.",
          confirmLabel: "Delete chat"
        });
        if (!confirmed) return;
        closePane(id);
        // A chat of another workspace can still be working in the background:
        // stop it and let go of it, as a delete in the open workspace does.
        const controller = controllers.get(id);
        if (controller) {
          controller.bridgeSendCancelled = true;
          controller.sendSeq = (controller.sendSeq ?? 0) + 1;
          controller.starting = false;
        }
        if (controller?.running) await api.stopAgent(id).catch(() => {});
        doneChats.delete(id);
        if (controller) {
          cancelScheduledPersist(controller);
          controller.chat.dispose();
          controller.chat.node.remove();
          controllers.delete(id);
        }
        await api.deleteThread(path, id);
        sidebar.reloadScope(path);
        void remoteSyncThreadList(remoteScopeList());
      }
      return;
    }
    if (action === "export") {
      // A chat still being written is saved first, so the file has it all.
      const controller = controllers.get(id);
      if (controller && here) await persistThread(controller, true);
      const thread = await api.loadThread(path, id);
      const day = new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
      const saved = await api.saveTextAs(threadMarkdown(thread ?? {}, day), exportFileName(thread?.title ?? ""), "Export chat");
      if (saved) showToast(`Chat saved to ${saved}`);
      return;
    }
    if (action === "fork") {
      // A chat still being written is saved first, so the copy has it all.
      const controller = controllers.get(id);
      if (controller && here) await persistThread(controller, true);
      const newId = await api.forkThread(path, id);
      if (here) {
        await refreshThreads();
        await loadThread(newId, "code");
      } else {
        sidebar.reloadScope(path);
        await openProjectThread(path, newId);
      }
      showToast("Session forked - you're in the copy now");
      void remoteSyncThreadList(remoteScopeList());
      return;
    }
    const flags =
      action === "pin" ? { pinned: true } : action === "unpin" ? { pinned: false } : { archived: action === "archive" };
    await api.setThreadFlags(path, id, flags);
    if (here) await refreshThreads();
    else sidebar.reloadScope(path);
    void remoteSyncThreadList(remoteScopeList());
    if (action === "archive") showToast("Session archived - Options → All conversations shows it again");
  } catch (error) {
    showToast(`That did not work: ${String(error)}`);
  }
}

/** A sidebar action on a Bridge chat: delete, export, pin and archive, in the Bridge list. */
async function bridgeThreadAction(id: string, action: ThreadAction) {
  try {
    if (action === "split") {
      await openInSplit(id, undefined, null);
      return;
    }
    if (action === "delete") {
      await deleteThread(id);
      return;
    }
    if (action === "archive") void api.bridgeClose(id);
    const controller = controllers.get(id);
    if (action === "export") {
      if (controller) await persistThread(controller, true);
      const thread = await api.loadThread(null, id, "bridge");
      const day = new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
      const saved = await api.saveTextAs(threadMarkdown(thread ?? {}, day), exportFileName(thread?.title ?? ""), "Export chat");
      if (saved) showToast(`Chat saved to ${saved}`);
      return;
    }
    if (action !== "pin" && action !== "unpin" && action !== "archive" && action !== "unarchive") {
      showToast("Bridge chats can be pinned, archived, exported or deleted");
      return;
    }
    const flags =
      action === "pin" ? { pinned: true } : action === "unpin" ? { pinned: false } : { archived: action === "archive" };
    await api.setThreadFlags(null, id, flags, "bridge");
    await refreshThreads("bridge");
  } catch (error) {
    showToast(`That did not work: ${String(error)}`);
  }
}

/**
 * A sidebar action on a Chat-side chat. Every read and write names the Chat
 * side's own list; Chat-side threads sync to the phone under CHAT_REMOTE_SCOPE
 * (never Chrome).
 */
async function chatThreadAction(id: string, action: ThreadAction) {
  try {
    if (action === "split") return;
    if (action === "delete") {
      await deleteThread(id);
      return;
    }
    const controller = controllers.get(id);
    if (action === "to-code") {
      if (controller) await persistThread(controller, true);
      const thread = await api.loadThread(null, id, "chat");
      const day = new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
      await moveChatToCode(thread?.title ?? "Chat plan", threadMarkdown(thread ?? {}, day));
      return;
    }
    if (action === "export" || action === "export-word" || action === "export-pdf") {
      if (controller) await persistThread(controller, true);
      const thread = await api.loadThread(null, id, "chat");
      const day = new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
      if (action === "export-word") {
        const saved = await api.saveWordAs(
          threadMarkdown(thread ?? {}, day),
          exportFileName(thread?.title ?? "", "docx")
        );
        if (saved) showToast(`Word document saved to ${saved}`);
      } else if (action === "export-pdf") {
        await printThreadAsPdf(thread ?? {});
      } else {
        const saved = await api.saveTextAs(threadMarkdown(thread ?? {}, day), exportFileName(thread?.title ?? ""), "Export chat");
        if (saved) showToast(`Chat saved to ${saved}`);
      }
      return;
    }
    if (action === "fork") {
      if (controller) await persistThread(controller, true);
      const newId = await api.forkThread(null, id, "chat");
      // The copy sits in the same group as the chat it came from.
      const group = chatThreads.find((thread) => thread.id === id)?.group;
      if (group) await api.setThreadFlags(null, newId, { group }, "chat");
      await refreshThreads("chat");
      void remoteSyncThreadList(remoteScopeList());
      await loadThread(newId, "chat");
      showToast("Chat forked - you're in the copy now");
      return;
    }
    const flags =
      action === "pin" ? { pinned: true } : action === "unpin" ? { pinned: false } : { archived: action === "archive" };
    await api.setThreadFlags(null, id, flags, "chat");
    await refreshThreads("chat");
    void remoteSyncThreadList(remoteScopeList());
  } catch (error) {
    showToast(`That did not work: ${String(error)}`);
  }
}

/** Print / Save-as-PDF for an entire Chat-side thread, pictures included. */
async function printThreadAsPdf(thread: Parameters<typeof threadPrintHtml>[0] & { title?: string }): Promise<void> {
  document.getElementById("print-sheet")?.remove();
  const sheet = document.createElement("div");
  sheet.id = "print-sheet";
  const day = new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  sheet.innerHTML = threadPrintHtml(thread, day, renderMarkdown, (src) =>
    /^(data:|blob:)/i.test(src) ? src : convertFileSrc(src)
  );
  document.body.appendChild(sheet);
  const imgs = Array.from(sheet.querySelectorAll<HTMLImageElement>("img"));
  if (imgs.length > 0) {
    await Promise.race([
      Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                img.addEventListener("load", () => resolve(), { once: true });
                img.addEventListener("error", () => resolve(), { once: true });
              })
        )
      ),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1500))
    ]);
  }
  document.body.classList.add("printing-answer");
  const title = document.title;
  document.title = exportFileName(thread?.title ?? "", "pdf").replace(/\.pdf$/, "");
  const done = () => {
    sheet.remove();
    document.body.classList.remove("printing-answer");
    document.title = title;
  };
  window.addEventListener("afterprint", done, { once: true });
  window.print();
}

/** Hand a Chat-side plan or answer off into a fresh Code-side chat with `chat-handoff.md` attached. */
async function moveChatToCode(title: string, content: string): Promise<void> {
  if (!content.trim()) {
    showToast("Nothing in this chat to move yet");
    return;
  }
  const handoff = buildCodeHandoff(title, content);
  const file = await api.saveAttachment(handoff.fileName, utf8Base64(handoff.content));
  sidebar.groups.closeView();
  if (chatOffScreen()) setViewMode("chat");
  enterSide("code");
  startNewThread();
  active?.chat.restoreDraft(handoff.prompt, [file]);
  showToast("Moved to Code — pick a project if needed and press Send");
}

/** Read the Chat side's groups again and hand them to the sidebar. */
async function refreshChatGroups() {
  const groups = await api.chatGroups().catch(() => null);
  if (!groups) return;
  chatGroups = groups;
  sidebar.setChatGroups(groups);
}

/** The Chat side's groups, saved whole; the sidebar draws them as kept. */
async function saveChatGroups(next: ChatGroup[]) {
  chatGroups = await api.setChatGroups(next);
  sidebar.setChatGroups(chatGroups);
}

/** Make, rename or delete a Chat-side group, or move a chat in or out of one. */
async function chatGroupAction(intent: ChatGroupIntent) {
  try {
    if (intent.kind === "move") {
      await api.setThreadFlags(null, intent.id, { group: intent.group ?? "" }, "chat");
      await refreshThreads("chat");
      return;
    }
    if (intent.kind === "newChat") {
      sidebar.groups.closeView();
      const controller = startNewThread();
      // Its flag is set on its first save (persistThread): a chat with no file
      // yet cannot hold one.
      newChatGroups.set(controller.id, intent.group);
      sidebar.openChatGroup(intent.group);
      return;
    }
    if (intent.kind === "files") {
      const group = intent.group;
      const rows = (files: GroupFile[]) => files.map((file) => ({ name: file.name, detail: formatSize(file.size) }));
      await manageFiles({
        title: `Files for "${group.name}"`,
        message:
          "Replies in this group open these when a question needs one. PDF, Word, Excel, PowerPoint, text files and pictures, up to 20 files of 50 MB each. They are copies: your own files stay as they are.",
        files: rows(await api.chatGroupFiles(group.id)),
        add: async () => {
          const paths = await api.pickFilePaths();
          if (!paths.length) return null;
          const added = await api.addChatGroupFiles(group.id, paths);
          return { files: rows(added.files), refused: added.refused };
        },
        remove: async (name) => rows(await api.removeChatGroupFile(group.id, name))
      });
      return;
    }
    if (intent.kind === "instructions") {
      const group = intent.group;
      const text = await editNotes({
        title: `Instructions for "${group.name}"`,
        message: "Every reply in this group follows these. For example: answer as my thesis adviser, or reply in Tagalog.",
        value: group.instructions ?? "",
        limit: 4000
      });
      if (text === null) return;
      await saveChatGroups(chatGroups.map((entry) => (entry.id === group.id ? { ...entry, instructions: text.trim() } : entry)));
      showToast(text.trim() ? `Instructions saved for ${group.name}` : `Instructions removed from ${group.name}`);
      return;
    }
    if (intent.kind === "delete") {
      const confirmed = await confirmAction({
        title: `Delete the group "${intent.group.name}"?`,
        message: "Its chats stay and go back to the list. Files added to the group are removed from the app; your own files stay.",
        confirmLabel: "Delete group"
      });
      if (!confirmed) return;
      await saveChatGroups(chatGroups.filter((group) => group.id !== intent.group.id));
      await refreshThreads("chat");
      return;
    }
    const current = intent.kind === "rename" ? intent.group : null;
    const name = await askText({
      title: current ? "Rename the group" : "New group",
      message: current ? "A new name for this group." : "A group keeps related chats together in the list.",
      value: current?.name ?? "",
      confirmLabel: current ? "Rename" : "Create group",
      validate: async (value) => {
        const wanted = value.trim().toLowerCase();
        if (wanted.length > 40) return "Keep the name to 40 characters or fewer";
        const taken = chatGroups.some((group) => group.id !== current?.id && group.name.toLowerCase() === wanted);
        return taken ? "There is already a group with that name" : null;
      }
    });
    if (!name || name === current?.name) return;
    if (current) {
      await saveChatGroups(chatGroups.map((group) => (group.id === current.id ? { ...group, name } : group)));
      return;
    }
    const id = crypto.randomUUID();
    await saveChatGroups([...chatGroups, { id, name }]);
    sidebar.openChatGroup(id);
    if (intent.kind === "new" && intent.moveId) {
      await api.setThreadFlags(null, intent.moveId, { group: id }, "chat");
      await refreshThreads("chat");
    }
  } catch (error) {
    showToast(`That did not work: ${String(error)}`);
  }
}

/** A chat renamed from the sidebar, in the open workspace or any other. */
async function renameThreadIn(path: string | null, id: string, title: string) {
  if (threadSide(id) === "chat" || (path ?? null) === (project ?? null)) {
    await renameThread(id, title);
    return;
  }
  // A chat working in the background for that workspace keeps saving itself:
  // its own copy of the title changes first, or its next save puts the old
  // name back (Oct 13: a running "New chat" renamed, then "New chat" again).
  const controller = controllers.get(id);
  if (controller) controller.title = title;
  await api.renameThread(path, id, title).catch(() => {});
  // A save already on its way with the old name may land after the rename;
  // one more save with the new one has the last word.
  if (controller) await persistThread(controller);
  sidebar.reloadScope(path);
  void remoteSyncThreadList(remoteScopeList());
}

async function renameThread(id: string, title: string) {
  // The chat's own title first, so a save while the rename is written cannot
  // carry the old one back; then a last save with the new name.
  const controller = controllers.get(id);
  if (controller) controller.title = title;
  const which = threadSide(id);
  await api.renameThread(which === "code" ? project : null, id, title, sideArg(which)).catch(() => {});
  if (controller) await persistThread(controller);
  await refreshThreads(which);
  void remoteSyncThreadList(remoteScopeList());
}

/** Forget every chat: controllers belong to the project they were loaded from. */
/**
 * The open project changed. Chats that are still working stay alive in the
 * background - each one keeps its own project, and its run goes on there -
 * and every other chat is put away (it is on disk and opens again from the
 * tree).
 */
function resetControllers() {
  // A split belongs to the project being left; tear it down before its chats go.
  exitSplit();
  // A chat still being read from disk belongs to the project being left.
  loadToken++;
  for (const [id, controller] of Array.from(controllers.entries())) {
    controller.chat.node.remove();
    // A working chat is only taken off screen: it keeps its brain and its
    // listeners for when it is opened again.
    if (controller.running) continue;
    cancelScheduledPersist(controller);
    controller.chat.dispose();
    controllers.delete(id);
  }
  active = null;
  previewPanel.setViewedSession(null);
}

async function deleteAllThreads() {
  // Deleting everything asks first too, with a plain warning: it is the one
  // action in the sidebar that cannot be walked back.
  const confirmed = await confirmAction({
    title: "Delete all chats?",
    message:
      "Every chat in this project and all its messages will be gone. This can't be undone.",
    confirmLabel: "Delete all chats"
  });
  if (!confirmed) return;
  exitSplit();
  // Everything in this project goes, runs included: their events would have
  // nowhere to land. Chats working in other projects are not touched.
  for (const [id, controller] of Array.from(controllers.entries())) {
    // Only Code chats in this project go: other projects, Chat, and Bridge stay.
    if (controller.scope !== project || controller.side !== "code") {
      controller.chat.node.remove();
      continue;
    }
    controller.bridgeSendCancelled = true;
    controller.sendSeq = (controller.sendSeq ?? 0) + 1;
    controller.starting = false;
    if (controller.running) void api.stopAgent(controller.id).catch(() => {});
    cancelScheduledPersist(controller);
    controller.chat.dispose();
    controller.chat.node.remove();
    controllers.delete(id);
  }
  for (const [id, chat] of Array.from(doneChats.entries())) {
    if (chat.scope === project) doneChats.delete(id);
  }
  active = null;
  previewPanel.setViewedSession(null);
  await api.deleteAllThreads(project).catch(() => {});
  startNewThread();
  await refreshThreads();
  void remoteSyncThreadList(remoteScopeList());
}

// ── phone access: a command from the phone runs the same paths ─────────────

/** A plain UUID, the only shape a phone-minted thread id may have. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Every scope the phone should see: the open project, the recent ones, and
 * the no-project scope. Recent projects keep their chats listed on the phone
 * even while they are not open here.
 */
function remoteScopeList(): Array<string | null> {
  // A folder that was moved or deleted is not offered: a chat there cannot run.
  const scopes: Array<string | null> = project && !missingProject(project) ? [project] : [];
  for (const recent of settings?.recentProjects ?? []) {
    // A folder that was moved or deleted is not offered: a chat there cannot run.
    if (recent && !scopes.includes(recent) && !missingProject(recent)) scopes.push(recent);
  }
  if (!scopes.includes(null)) scopes.push(null);
  return scopes;
}

/** Push the titles - not the transcripts - so a fresh phone has a list. */
function seedPhoneView() {
  void remoteSyncThreadList(remoteScopeList());
  for (const controller of controllers.values()) {
    if (!publishesToPhone(controller.side, controller.ephemeral)) continue;
    remotePublishThread(
      phoneScope(controller),
      storedThreadFor(controller),
      controller.chat.attachmentPreviews()
    );
  }
}

/** The controller for a phone-named chat, loading it from disk when needed. */
async function controllerForThread(
  threadId: string,
  scope: string | null
): Promise<ChatController | null> {
  try {
    if (scope === CHAT_REMOTE_SCOPE) {
      const controller = await storedController(null, threadId, "chat");
      return controller.side === "chat" && !controller.ephemeral ? controller : null;
    }
    const controller = await storedController(scope, threadId);
    return controller.side === "code" ? controller : null;
  } catch {
    return null;
  }
}

/**
 * A scope value as the phone stores it; "global" means no project, and
 * `CHAT_REMOTE_SCOPE` (`__chat__`) is the Chat side. The phone may only name
 * a folder this computer already lists as a project, given back in the desk's
 * own spelling; any other folder is undefined, and the command is refused.
 */
function scopeFromPayload(payload: any): string | null | undefined {
  if (payload?.scope === CHAT_REMOTE_SCOPE) return CHAT_REMOTE_SCOPE;
  if (typeof payload?.scope !== "string" || payload.scope === "global") return null;
  const wanted = folderKey(payload.scope);
  const known = [...projects.map((item) => item.path), ...remoteScopeList()];
  return known.find((path): path is string => typeof path === "string" && folderKey(path) === wanted);
}

/** Whether the project list marks this folder as moved or deleted. */
function missingProject(path: string): boolean {
  const key = folderKey(path);
  return projects.some((item) => item.exists === false && folderKey(item.path) === key);
}

/** One spelling per folder: Windows paths ignore case and slash direction. */
function folderKey(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return IS_WINDOWS ? trimmed.replace(/\//g, "\\").toLowerCase() : trimmed;
}

/** The answer to a phone command that names a folder the desk does not list. */
const UNKNOWN_SCOPE: RemoteCommandResult = {
  ok: false,
  error: "That folder is not one of the projects on this computer."
};

/** The answer to a phone command for a project whose folder was moved or deleted. */
const MISSING_SCOPE: RemoteCommandResult = {
  ok: false,
  error: "That folder is no longer on this computer - it was moved or deleted. Pick another folder."
};

/**
 * Files a phone attached: fetched from the private bucket and saved here as
 * ordinary attachments, so the run treats them exactly like files picked at
 * the desk. A file that cannot be fetched is skipped; the prompt still runs.
 */
async function remoteAttachments(payload: any): Promise<AttachmentInfo[]> {
  const list = Array.isArray(payload?.attachments) ? payload.attachments : [];
  const attachments: AttachmentInfo[] = [];
  for (const item of list.slice(0, 5)) {
    const path = typeof item?.path === "string" ? item.path : "";
    const name = typeof item?.name === "string" && item.name ? item.name : "file";
    if (!path) continue;
    try {
      const dataBase64 = await downloadRemoteFile(path);
      attachments.push(await api.saveAttachment(name, dataBase64));
    } catch (error) {
      console.warn("phone attachment skipped:", error);
    }
  }
  return attachments;
}

/**
 * A prompt from outside this window: the paired phone, or the side panel of
 * the extension in the user's Chrome. The phone's runs keep the approval gate
 * shut (nobody is at the desk); Chrome is on this PC, so its runs ask as a
 * prompt typed here does, and the panel can answer the card too.
 */
async function runRemotePrompt(
  command: RemoteCommand,
  from: "phone" | "chrome" = "phone"
): Promise<RemoteCommandResult> {
  const phone = from === "phone";
  const payload = command.payload ?? {};
  // Bridge chats take the phone's typing only while the switch is on (Phone access).
  if (typeof payload.scope === "string" && payload.scope.startsWith(BRIDGE_REMOTE_PREFIX)) {
    return phone ? runRemoteBridgePrompt(command) : { ok: false, error: BRIDGE_REMOTE_REFUSAL };
  }
  // Checked before anything is fetched: a refused folder costs no downloads.
  const scope = scopeFromPayload(payload);
  if (scope === undefined) return UNKNOWN_SCOPE;
  if (!phone && scope === CHAT_REMOTE_SCOPE) return UNKNOWN_SCOPE;
  if (scope && scope !== CHAT_REMOTE_SCOPE && missingProject(scope)) return MISSING_SCOPE;
  const isChatPhone = phone && (scope === CHAT_REMOTE_SCOPE || payload.side === "chat");
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  const attachments = await remoteAttachments(payload);
  if (!text && attachments.length === 0) return { ok: false, error: "The message was empty." };
  // Talking to the AI hands it the pane back, from the phone as from the desk:
  // a Pause pressed on the phone has no Resume left once the answer ended.
  previewPanel.resumeControl();
  const rawGoal = goalCommandText(text);
  if (isChatPhone && rawGoal !== null) return { ok: false, error: "Goals are only available in Code mode." };
  const goalText = isChatPhone ? null : rawGoal;
  if (goalText === "") return { ok: false, error: "Type the objective after /goal." };

  let controller: ChatController | null = null;
  if (command.threadId) {
    controller = await controllerForThread(command.threadId, isChatPhone ? CHAT_REMOTE_SCOPE : scope);
    if (!controller) {
      return { ok: false, error: "That chat is not on this computer any more." };
    }
  } else {
    // A brand-new chat from the phone: the phone minted the id so it can watch
    // its own thread, and the desk adopts it - but only when it is a plain
    // UUID, because the id becomes part of a filename on disk.
    const hint = typeof payload.new_thread_id === "string" ? payload.new_thread_id : "";
    const id = UUID_PATTERN.test(hint) ? hint : undefined;
    controller = createController(
      isChatPhone ? { scope: null, id, side: "chat" } : { scope: scope ?? project, id, side: "code" }
    );
  }

  // Bridge providers require interactively typed prompts in the desktop window
  // rather than unattended phone or Chrome extension runs.
  if (controller.side === "bridge") {
    return { ok: false, error: BRIDGE_REMOTE_REFUSAL };
  }

  // A phone-created chat's command row has no thread id yet; the phone tracks
  // its Stop button through that row, so bind it before the run starts -
  // else a run that ends first settles nothing and the phone keeps showing Stop.
  if (phone) await remoteBindCommand(command.id, controller.id);
  // The panel follows the chat its prompt went to, a new one included.
  else chromePanelShow(controller.id);

  // The phone's picker sends what it showed: the chat adopts the model, the
  // desk adopts the effort and the mode, exactly as if all had been chosen
  // here. The mode comes back so the notice can name it truthfully.
  const phoneMode = await adoptPhoneRunSettings(controller, payload);

  // The desk should know which prompts came from the phone. The phone sees
  // this line too.
  controller.chat.addNotice(
    phone
      ? { title: "From your phone", lines: phoneNoticeLines(phoneMode, controller.side === "chat") }
      : {
          title: "From your Chrome",
          lines: [
            "This prompt came from the HORMACHUELOS panel in your Chrome. Steps that need your yes ask here and in the panel."
          ]
        }
  );

  // "/goal <objective>" from the phone sets the chat's goal as it does typed
  // here; the objective itself is then the message.
  if (goalText !== null) {
    controller.goal = { text: goalText, status: "active" };
    controller.goalContinues = 0;
    controller.chat.setGoal(controller.goal);
  }
  const page = phone ? "" : chromePageLine(payload.page);
  const prompt = page ? `${goalText ?? text}\n\n${page}` : (goalText ?? text);

  if (controller.running) {
    // The desk is busy: the message waits its turn, exactly as if it had been
    // typed into the composer while the chat ran.
    controller.queue.push({
      id: crypto.randomUUID(),
      text: prompt,
      attachments,
      remote: phone
    });
    controller.chat.setQueue(controller.queue);
    if (!phone) chromePanelSend({ kind: "queued", threadId: controller.id });
    return { ok: true };
  }

  const blocked = await submitPrompt(controller, prompt, attachments, { remote: phone });
  if (!phone) publishToChrome(controller, true);
  return blocked ? { ok: false, error: blocked } : { ok: true };
}

const BRIDGE_REMOTE_REFUSAL = "Remote prompts are disabled in Bridge mode. Type directly in the desktop window.";
const BRIDGE_PHONE_OFF =
  "Bridge messages from your phone are off. Turn them on in Settings > Phone access on your computer.";

/**
 * A Bridge message typed on the paired phone. The agent is the person's own
 * program on this PC, signed in here, run exactly as a message typed at the
 * desk - so the rules keep it a person's message: one message per tap (never
 * queued behind a running reply) and never the third-party tools. A step that
 * needs a yes waits for one, answered here or on the phone.
 */
/**
 * A Bridge message or answer from the phone runs only while the person who
 * tapped it is still there: one the computer picks up late (it slept, or was
 * offline) is refused, never run with nobody watching.
 */
const PHONE_BRIDGE_FRESH_MS = 3 * 60 * 1000;
const PHONE_BRIDGE_STALE = "This was sent from your phone a while ago, so it was not run. Send it again.";

function phoneBridgeStale(command: RemoteCommand): boolean {
  return Date.now() - command.createdAt > PHONE_BRIDGE_FRESH_MS;
}

/** Sign-in and account commands stay at the computer, where the person signs in. */
const PHONE_ACCOUNT_COMMAND = /^\/(login|logout|auth|setup-token|signin|signout|sign-in|sign-out)\b/i;

async function runRemoteBridgePrompt(command: RemoteCommand): Promise<RemoteCommandResult> {
  if (!phoneBridgeAllowed()) return { ok: false, error: BRIDGE_PHONE_OFF };
  if (phoneBridgeStale(command)) return { ok: false, error: PHONE_BRIDGE_STALE };
  const payload = command.payload ?? {};
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text) return { ok: false, error: "The message was empty." };
  if (PHONE_ACCOUNT_COMMAND.test(text)) {
    return { ok: false, error: "Sign-in and account commands work on your computer only." };
  }
  const folderRaw = String(payload.scope).slice(BRIDGE_REMOTE_PREFIX.length);
  if (!bridgeAgents.length) await refreshBridgeAgents();
  const offAgent = (agent: { name: string }) => ({
    ok: false as const,
    error: `${agent.name} takes messages on your computer only, to keep the account safe.`
  });

  let controller: ChatController | null = null;
  if (command.threadId) {
    try {
      const stored = await storedController(null, command.threadId, "bridge");
      controller = stored.side === "bridge" ? stored : null;
    } catch {
      controller = null;
    }
    if (!controller) return { ok: false, error: "That chat is not on this computer any more." };
  } else {
    // A new chat works in a folder this desk lists: a Code folder, or one a
    // Bridge chat already works in.
    const folder =
      knownProject(folderRaw)?.path ??
      bridgeThreads.map((meta) => meta.folder).find((item) => !!item && folderKey(item) === folderKey(folderRaw));
    if (!folder) return UNKNOWN_SCOPE;
    if (missingProject(folder)) return MISSING_SCOPE;
    const wanted = typeof payload.agent === "string" ? payload.agent : "";
    const agent = bridgeAgents.find((item) => item.id === wanted);
    if (!agent) return { ok: false, error: "That coding agent is not on this computer." };
    if (!bridgePhoneOk(agent.driver ?? agent.id)) return offAgent(agent);
    const hint = typeof payload.new_thread_id === "string" ? payload.new_thread_id : "";
    controller = createController({ scope: folder, id: UUID_PATTERN.test(hint) ? hint : undefined, side: "bridge" });
    controller.bridgeAgent = agent.id;
  }
  await remoteBindCommand(command.id, controller.id);
  // Every check runs after the last wait, with nothing awaited between it and
  // the run starting: two commands at once, or the switch turned off meanwhile,
  // cannot both get through.
  if (!phoneBridgeAllowed()) return { ok: false, error: BRIDGE_PHONE_OFF };
  const agent = bridgeAgentOf(controller);
  // No agent known is no agent checked: refuse rather than let the run pick one.
  if (!agent) return { ok: false, error: "No coding agent is ready on this computer." };
  if (!bridgePhoneOk(agent.driver ?? agent.id)) return offAgent(agent);
  // One message per tap: nothing waits behind a reply that is still going.
  if (controller.running || controller.bridgeRunActive) {
    return { ok: false, error: "This chat is still working. Send your message when it finishes." };
  }
  controller.chat.addNotice({
    title: "From your phone",
    lines: ["This message came from your phone. A step that needs your yes waits for it, here or on the phone."]
  });
  const blocked = await submitPrompt(controller, text, [], { remote: true });
  return blocked ? { ok: false, error: blocked } : { ok: true };
}

/** The model a phone prompt asked for, when the account may still use it. */
function phoneModelPick(payload: any): ModelSelection | null {
  const provider = typeof payload?.provider === "string" ? payload.provider : "";
  const model = typeof payload?.model === "string" ? payload.model : "";
  if (!provider || !model) return null;
  const allowed = oneRowPerModel(codeModelOptions(accessProviders, accessModels), null);
  if (!allowed.some((item) => item.provider === provider && item.model === model)) {
    console.warn("phone model not on the menu:", provider, model);
    return null;
  }
  return { provider, model };
}

/** The mode a phone prompt asked for; unknown values are ignored. */
function phoneAgentMode(payload: any): AgentMode | null {
  const value = typeof payload?.mode === "string" ? payload.mode.trim().toLowerCase() : "";
  return value && isAgentMode(value) ? value : null;
}

/**
 * The notice for a prompt that came from the phone. Plan and Ask are read-only,
 * so the line must not promise "full access" when the run has none.
 */
function phoneNoticeLines(mode: AgentMode | null, chatSide = false): string[] {
  if (chatSide) {
    return ["This prompt came from your phone in Chat mode."];
  }
  if (mode === "plan") {
    return [
      "This prompt came from your phone in Plan mode: it reads this PC and writes a plan, but changes nothing."
    ];
  }
  if (mode === "ask") {
    return [
      "This prompt came from your phone in Ask mode: it answers from this PC and changes nothing."
    ];
  }
  const named: Partial<Record<AgentMode, string>> = {
    build: "Build",
    ultra: "Ultra",
    fast: "Fast",
    agentic: "Agentic",
    motion: "Motion"
  };
  const label = mode ? named[mode] : null;
  // Only Full access runs everything; under the other two levels a step that
  // would ask is skipped (nobody is at the desk to answer) and named instead.
  const full = normalApproval(settings?.approval) === "full";
  const came = label
    ? `This prompt came from your phone in ${label} mode`
    : "This prompt came from your phone";
  return [
    full
      ? `${came}, with full access here.`
      : `${came}. Steps that need your yes at this computer are skipped and listed in the answer.`
  ];
}

/**
 * Apply what a phone's picker showed. The chat adopts the model - the desk's
 * own picker does the same for the chat on screen - the effort becomes the
 * desk's exactly as if the slider had moved here, and the mode moves both the
 * picker and the saved default, so this run and the next one on the desk match
 * what the phone showed. Returns the mode it adopted, for the notice.
 */
async function adoptPhoneRunSettings(
  controller: ChatController,
  payload: any
): Promise<AgentMode | null> {
  if (controller.side === "chat") {
    const wanted = typeof payload?.model === "string" ? payload.model : "";
    if (CHAT_MODELS.includes(wanted)) {
      controller.provider = HOUSE_PROVIDER;
      controller.model = wanted;
      controller.chat.setContextLimit(wanted);
      controller.chat.setActiveModel(HOUSE_PROVIDER, wanted);
      chatModelPick = wanted;
      try {
        localStore()?.setItem(CHAT_MODEL_KEY, wanted);
      } catch {
        /* The run still keeps the picked model; only the default stays put. */
      }
      if (controller === active) chatModelMenu.set(wanted, chatLock);
    }
    if (typeof payload?.effort === "string") {
      // The phone's pick belongs to this chat's model, like the desk's.
      const level = normalizeEffort(payload.effort);
      rememberModelEffort(effortKey("chat", HOUSE_PROVIDER, controller.model), level);
      if (controller === active) chatModelMenu.setEffort(chatEffortFor(controller.model));
      controller.chat.setEffort(chatEffortFor(controller.model));
    }
    return null;
  }
  const picked = phoneModelPick(payload);
  if (picked) {
    controller.provider = picked.provider;
    controller.model = picked.model;
    controller.chat.setContextLimit(picked.model);
    controller.chat.setActiveModel(picked.provider, picked.model);
    if (controller === active) {
      previewPanel.setModel(picked.provider, picked.model);
    }
    const current = settings;
    if (current && (current.provider !== picked.provider || current.model !== picked.model)) {
      try {
        settings = await api.saveSettings({
          provider: picked.provider,
          model: picked.model,
          // A custom base URL belongs to the provider it was entered for.
          baseUrl: picked.provider === current.provider ? current.baseUrl : null,
          maxIterations: current.maxIterations,
          theme: current.theme
        });
        modelPicker.setSelection(picked);
        announcePhoneCatalog();
      } catch {
        /* The run still keeps the picked model; only the default stays put. */
      }
    }
  }
  if (typeof payload?.effort === "string") {
    // The phone's pick belongs to this chat's model, like the desk's.
    const level = normalizeEffort(payload.effort);
    rememberModelEffort(effortKey("code", controller.provider, controller.model), level);
    controller.chat.setEffort(codeEffortFor(controller.provider, controller.model));
    if (controller === active) modelPicker.setEffort(codeEffortFor(controller.provider, controller.model));
  }
  // The mode is the one thing the run itself reads from the picker, so it is
  // set before submitPrompt: Plan and Ask stay read-only even from a phone.
  const mode = phoneAgentMode(payload);
  if (mode) {
    modePicker.setSelection(mode);
    if (mode !== (settings?.agentMode ?? "none")) await changeAgentMode(mode);
  }
  return mode;
}

async function runRemoteStop(command: RemoteCommand): Promise<RemoteCommandResult> {
  if (!command.threadId) return { ok: false, error: "Which chat should stop?" };
  const controller = controllers.get(command.threadId);
  // Bridge runs are the person's own agent accounts: only the desk steers them.
  const scopeName = command.payload?.scope;
  const bridgeChat =
    controller?.side === "bridge" || (typeof scopeName === "string" && scopeName.startsWith(BRIDGE_REMOTE_PREFIX));
  if (bridgeChat && !phoneBridgeAllowed()) {
    return { ok: false, error: "Bridge chats are stopped from the desktop window." };
  }
  if (controller) {
    controller.bridgeSendCancelled = true;
    controller.sendSeq = (controller.sendSeq ?? 0) + 1;
    controller.starting = false;
    if (controller.running) runGuard.stopPressed(controller.id);
  }
  try {
    await api.stopAgent(command.threadId);
  } catch (error) {
    return { ok: false, error: String(error) };
  }
  // A phone has no queue to look at, so Stop means the chat really rests:
  // anything still waiting is cleared rather than started next.
  if (controller && controller.queue.length > 0) {
    controller.queue = [];
    controller.chat.setQueue(controller.queue);
  }
  return { ok: true };
}

async function runRemoteAnswer(command: RemoteCommand): Promise<RemoteCommandResult> {
  const payload = command.payload ?? {};
  if (typeof payload.confirm_id === "string") return runRemoteConfirmAnswer(command);
  const askId = typeof payload.ask_id === "string" ? payload.ask_id : "";
  const answers = payload.answers as AskAnswers | undefined;
  if (!askId || !answers || !Array.isArray(answers.answers)) {
    return { ok: false, error: "The answer was incomplete." };
  }
  // The card on screen settles through its own handle, so the desk records the
  // same "You answered" line and the reply lands in the right spot.
  for (const open of agentAskOpen.values()) {
    if (open.id === askId) {
      open.resolve(answers);
      return { ok: true };
    }
  }
  // No card: drop a queued copy of this exact question so the desk does not
  // ask a second time, then hand the answer straight to the waiting run.
  for (const queue of agentAsks.values()) {
    for (let index = queue.length - 1; index >= 0; index--) {
      if (queue[index].id === askId) queue.splice(index, 1);
    }
  }
  syncSidebar();
  try {
    await api.agentAnswer(askId, answers);
  } catch (error) {
    return { ok: false, error: String(error) };
  }
  return { ok: true };
}

async function runRemoteFetch(command: RemoteCommand): Promise<RemoteCommandResult> {
  if (!command.threadId) return { ok: false, error: "Which chat should load?" };
  const known = controllers.get(command.threadId);
  if (known && !publishesToPhone(known.side, known.ephemeral)) {
    return { ok: false, error: "That chat is not on this computer any more." };
  }
  if (known) {
    await persistThread(known);
    return { ok: true };
  }
  // A Bridge chat the desk has not opened since it started: read it to publish.
  const raw = command.payload?.scope;
  if (typeof raw === "string" && raw.startsWith(BRIDGE_REMOTE_PREFIX)) {
    try {
      remotePublishThread(raw, await api.loadThread(null, command.threadId, "bridge"));
    } catch {
      return { ok: false, error: "That chat is not on this computer any more." };
    }
    return { ok: true };
  }
  const scope = scopeFromPayload(command.payload ?? {});
  if (scope === undefined) return UNKNOWN_SCOPE;
  try {
    const stored =
      scope === CHAT_REMOTE_SCOPE
        ? await api.loadThread(null, command.threadId, "chat")
        : await api.loadThread(scope, command.threadId);
    remotePublishThread(scope, stored);
  } catch {
    return { ok: false, error: "That chat is not on this computer any more." };
  }
  return { ok: true };
}

/** A Code folder path the phone named, as this desk's list has it. */
function knownProject(raw: unknown): ProjectInfo | null {
  if (typeof raw !== "string" || !raw) return null;
  const wanted = folderKey(raw);
  return projects.find((info) => folderKey(info.path) === wanted) ?? null;
}

/**
 * The phone's folder and chat names, the same as the desk's sidebar menus:
 * add a Code folder (a name in Projects, or a full path), take one off the
 * list (its files and chats stay on disk), name a folder, rename a chat.
 */
async function runRemoteManage(command: RemoteCommand): Promise<RemoteCommandResult> {
  const payload = command.payload ?? {};
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  switch (payload.manage) {
    case "usage-refresh": {
      // A person's tap on the phone: reads the agents' limits, sends them no message.
      if (!phoneBridgeAllowed()) return { ok: false, error: BRIDGE_PHONE_OFF };
      const wait = phoneRefreshWait(phoneLimitsCheckedAt, Date.now());
      if (wait > 0) return { ok: false, error: `Checked a moment ago. Try again in ${wait} min.` };
      phoneLimitsCheckedAt = Date.now();
      await checkAgentLimits();
      announcePhoneCatalog();
      return { ok: true };
    }
    case "folder-add": {
      const folder = text(payload.folder, 400);
      if (!folder) return { ok: false, error: "Type a folder name." };
      // An agent started there could reach every file you have: pick a project inside it.
      if (
        /^[a-z]:[\\/]+users[\\/]+[^\\/]+[\\/]*$/i.test(folder) ||
        /^\/(home|users)\/[^/]+\/?$/i.test(folder) ||
        /^\/root\/?$/.test(folder) ||
        /^[a-z]:[\\/]+(windows|program files( \(x86\))?|programdata)([\\/]|$)/i.test(folder)
      ) {
        return { ok: false, error: "Pick a project folder, not your whole user or system folder." };
      }
      try {
        await api.addProjectFolder(folder);
      } catch (error) {
        return { ok: false, error: String(error) };
      }
      settings = await api.getSettings();
      await refreshProjects();
      void remoteSyncThreadList(remoteScopeList());
      return { ok: true };
    }
    case "folder-remove": {
      if (payload.side === "bridge") return removeBridgeFolder(text(payload.path, 2000));
      const info = knownProject(payload.path);
      if (!info) return { ok: false, error: "That folder is not on this computer's list." };
      const busy = Array.from(controllers.values()).some(
        (controller) => controller.running && controller.scope === info.path
      );
      if (busy) return { ok: false, error: "A chat is working in that folder. Stop it first." };
      if (info.path === project) await closeProject();
      projects = await api.removeRecentProject(info.path);
      settings = await api.getSettings();
      await refreshProjects();
      void remoteSyncThreadList(remoteScopeList());
      return { ok: true };
    }
    case "folder-rename": {
      // Code folders and Bridge folders alike: the name shown, never the folder on disk.
      const raw = text(payload.path, 2000);
      const name = text(payload.name, 80);
      // Only a folder this desk lists: a Code folder or one a Bridge chat works in.
      const path =
        knownProject(raw)?.path ??
        bridgeThreads.map((meta) => meta.folder).find((folder) => !!folder && folderKey(folder) === folderKey(raw));
      if (!path) return { ok: false, error: "That folder is not on this computer's list." };
      await renameProject(path, name);
      void remoteSyncThreadList(remoteScopeList());
      return { ok: true };
    }
    case "chat-rename": {
      const id = command.threadId;
      const title = text(payload.title, 120);
      if (!id || !title) return { ok: false, error: "Type a name for the chat." };
      const raw = payload.scope;
      if (typeof raw === "string" && raw.startsWith(BRIDGE_REMOTE_PREFIX)) {
        const controller = controllers.get(id);
        if (controller) controller.title = title;
        await api.renameThread(null, id, title, "bridge");
        if (controller) await persistThread(controller);
        await refreshThreads("bridge");
        void remoteSyncThreadList(remoteScopeList());
        return { ok: true };
      }
      const scope = scopeFromPayload(payload);
      if (scope === undefined) return UNKNOWN_SCOPE;
      if (scope === CHAT_REMOTE_SCOPE) {
        const controller = controllers.get(id);
        if (controller) controller.title = title;
        await api.renameThread(null, id, title, "chat");
        if (controller) await persistThread(controller);
        await refreshThreads("chat");
        void remoteSyncThreadList(remoteScopeList());
        return { ok: true };
      }
      // A Code chat: named by its own folder, never by the side the desk shows.
      const controller = controllers.get(id);
      if (controller) controller.title = title;
      await api.renameThread(scope, id, title);
      if (controller) await persistThread(controller);
      if ((scope ?? null) === (project ?? null)) await refreshThreads("code");
      sidebar.reloadScope(scope);
      void remoteSyncThreadList(remoteScopeList());
      return { ok: true };
    }
    default:
      return { ok: false, error: "That action is not available from a phone yet." };
  }
}

/**
 * A Bridge folder off the phone's list: its chats are archived, as the desk's
 * own Archive does - nothing is deleted, and Archived on the computer brings
 * them back.
 */
async function removeBridgeFolder(raw: string): Promise<RemoteCommandResult> {
  if (!phoneBridgeAllowed()) return { ok: false, error: BRIDGE_PHONE_OFF };
  if (!raw) return { ok: false, error: "Which folder?" };
  const inFolder = bridgeThreads.filter((meta) => !meta.archived && meta.folder && folderKey(meta.folder) === folderKey(raw));
  if (inFolder.length === 0) return { ok: false, error: "That folder has no Bridge chats on this computer." };
  if (inFolder.some((meta) => controllers.get(meta.id)?.running || controllers.get(meta.id)?.bridgeRunActive)) {
    return { ok: false, error: "A chat is working in that folder. Stop it first." };
  }
  for (const meta of inFolder) await api.setThreadFlags(null, meta.id, { archived: true }, "bridge");
  await refreshThreads("bridge");
  void remoteSyncThreadList(remoteScopeList());
  return { ok: true };
}

/**
 * Allow or Don't allow from the phone, for a step a Bridge chat waits on: only
 * while Bridge messages from the phone are on, only for the chat the command
 * names, and only while the step still waits. The card here closes with it.
 */
function runRemoteConfirmAnswer(command: RemoteCommand): RemoteCommandResult {
  if (!phoneBridgeAllowed()) return { ok: false, error: BRIDGE_PHONE_OFF };
  if (phoneBridgeStale(command)) return { ok: false, error: PHONE_BRIDGE_STALE };
  const payload = command.payload ?? {};
  const waiting = waitingConfirmForPhone(String(payload.confirm_id));
  const owner = waiting ? controllers.get(waiting.session) : undefined;
  if (!waiting || !owner || owner.side !== "bridge" || waiting.session !== command.threadId) {
    return { ok: false, error: "That step is not waiting any more." };
  }
  if (!phoneMayAnswer(owner)) return { ok: false, error: "That agent's steps are answered on your computer only." };
  if (!remoteConfirmMatches(waiting.session, waiting.phoneId, payload.title, payload.target)) {
    return { ok: false, error: "That step changed. Look at it again on your phone or here." };
  }
  const allow = payload.allow === true;
  owner.chat.addNotice({
    title: "From your phone",
    lines: [`${allow ? "Allowed" : "Not allowed"}: ${waiting.title || waiting.tool}`]
  });
  // Never "always allow" from the phone: each step gets its own yes.
  answerConfirmFromChrome(waiting.id, allow, false, waiting.session);
  return { ok: true };
}

/** The phone's live view: list screens/windows, start or stop the stream. */
async function runRemoteScreen(command: RemoteCommand): Promise<RemoteCommandResult> {
  const payload = command.payload ?? {};
  const action = typeof payload.action === "string" ? payload.action : "start";
  // The live preview rides the same command, so older databases need no change.
  if (action.startsWith("preview-")) {
    return phonePreviewAction(action, { ...payload, device: command.deviceId });
  }
  if (action === "control-start") return handleControlStart(payload, command.deviceId);
  // While a phone has control, only that phone may close the picture it steers by.
  const controller = phoneControlDevice();
  if (action === "stop" && controller && command.deviceId !== controller) return { ok: true };
  // Nor switch it: the controller's taps are mapped onto the screen it chose.
  if (action === "start" && controller && command.deviceId !== controller) {
    return { ok: false, error: "Another phone is controlling this computer right now. Try again when it is done." };
  }
  return screenShareAction(action, { ...payload, device: command.deviceId });
}

/** An approval card answered in the Chrome panel or on the phone: on screen here, or still queued. */
function answerConfirmFromChrome(id: string, allow: boolean, remember: boolean, session?: string): void {
  // An agent's own ids are not unique across chats: with a chat named, only its card counts.
  const ours = (item: { id: string; session: string } | null | undefined) =>
    !!item && item.id === id && (session === undefined || item.session === session);
  if (ours(remoteConfirmOpen)) {
    remoteConfirmOpen!.answer(allow, remember);
    return;
  }
  const index = remoteConfirms.findIndex(ours);
  if (index < 0) return;
  const [answered] = remoteConfirms.splice(index, 1);
  if (answered) syncPhoneConfirm(answered.session);
  syncSidebar();
  void api.agentConfirm(id, allow, remember).catch(() => {});
  chromePanelSend({ kind: "confirm_done", id });
}

/** Show chat `threadId` in the panel: a live chat's copy, or the saved one. */
async function openInChromePanel(threadId: string | null, scopeName: unknown): Promise<void> {
  chromePanelShow(threadId);
  if (!threadId) return;
  const known = controllers.get(threadId);
  if (known && !publishes(known.side)) {
    chromePanelSend({ kind: "error", text: "That chat is not on this computer any more.", gone: threadId });
    return;
  }
  if (known) {
    publishToChrome(known, true);
    return;
  }
  const scope = scopeFromPayload({ scope: scopeName });
  if (scope === undefined) {
    chromePanelSend({ kind: "error", text: "That chat's project is not on this computer any more.", gone: threadId });
    return;
  }
  try {
    const stored = await api.loadThread(scope, threadId);
    chromePanelSendThread({ scope, running: false, stored });
  } catch {
    chromePanelSend({ kind: "error", text: "That chat is not on this computer any more.", gone: threadId });
  }
}

onChromePanel(async (message) => {
  const threadId = typeof message?.threadId === "string" && message.threadId ? message.threadId : null;
  const command = (kind: RemoteCommand["kind"]): RemoteCommand => ({
    id: "chrome",
    kind,
    threadId,
    deviceId: null,
    payload: message ?? {},
    createdAt: Date.now()
  });
  try {
    switch (message?.kind) {
      case "prompt": {
        const result = await runRemotePrompt(command("prompt"), "chrome");
        if (!result.ok) chromePanelSend({ kind: "error", text: result.error });
        return;
      }
      case "stop":
        if (threadId) await runRemoteStop(command("stop"));
        return;
      case "confirm":
        answerConfirmFromChrome(String(message.id ?? ""), message.allow === true, message.remember === true);
        return;
      case "open":
        await openInChromePanel(threadId, message.scope);
        return;
      case "new":
        chromePanelShow(null);
        return;
      default:
        return;
    }
  } catch (error) {
    chromePanelSend({ kind: "error", text: String(error) });
  }
});

onRemoteCommand(async (command) => {
  try {
    switch (command.kind) {
      case "prompt":
        return await runRemotePrompt(command);
      case "stop":
        return await runRemoteStop(command);
      case "answer":
        return await runRemoteAnswer(command);
      case "fetch":
        // Folder and chat names ride the fetch command, so older databases need no change.
        if (typeof command.payload?.manage === "string") return await runRemoteManage(command);
        return await runRemoteFetch(command);
      case "screen":
        return await runRemoteScreen(command);
      default:
        return { ok: false, error: "That action is not available from a phone yet." };
    }
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

/** Read the projects list again and redraw it. */
async function refreshProjects() {
  try {
    projects = await api.projectList();
  } catch (error) {
    workspace.appendConsole("stderr", `Could not read the projects list: ${String(error)}`);
  }
  sidebar.setProjects(projects, project);
  // The phone lists the same folders.
  announcePhoneCatalog();
}

/**
 * Before the open project changes. Working chats carry on in the background
 * (each run keeps its own project), so nothing is stopped; a save that was
 * waiting on its timer is written now rather than dropped with the chat.
 */
async function readyToSwitchProject(): Promise<boolean> {
  for (const controller of controllers.values()) {
    if (controller.running || controller.persistTimer === undefined) continue;
    cancelScheduledPersist(controller);
    await persistThread(controller, true);
  }
  return true;
}

/** Show a newly opened (or closed) project everywhere it appears: a fresh
 *  chat, or the chat asked for. */
async function showOpenedProject(openThread?: string) {
  settings = await api.getSettings();
  // A project is the Code side's: opening one brings the Code side up.
  enterSide("code");
  resetControllers();
  updateProjectContext();
  workspace.onProjectChanged();
  await refreshThreads();
  await refreshProjects();
  if (openThread) await loadThread(openThread, "code");
  else startNewThread();
  void offerDataProtection();
}

/** Projects already asked about protecting their data folders, answered either way. */
const PROTECTION_OFFERED_KEY = "hm.protection.offered";

async function offerDataProtection() {
  const info = projects.find((item) => item.path === project);
  if (!info || !info.exists || info.prefs.protected.length > 0) return;
  let offered: string[] = [];
  try {
    offered = JSON.parse(window.localStorage.getItem(PROTECTION_OFFERED_KEY) ?? "[]");
  } catch {
    offered = [];
  }
  if (offered.includes(info.path)) return;
  const hints = await api.projectSafetyHints(info.path).catch(() => null);
  if (!hints || hints.suggestedProtected.length === 0) return;
  try {
    window.localStorage.setItem(PROTECTION_OFFERED_KEY, JSON.stringify([...offered, info.path]));
  } catch {
    /* asking again next time is the only cost */
  }
  const names = hints.suggestedProtected.join(", ");
  const protect = await confirmAction({
    title: "Protect this project's data?",
    message: `${info.name} has folders that look like live data: ${names}. Protected folders are never changed without your approval - even in Full access - and tests are told to use a temporary folder instead. You can change this any time in the project's menu under Protected folders.`,
    confirmLabel: "Protect them",
    tone: "primary"
  });
  if (!protect) return;
  projects = await api.setProjectPrefs(info.path, { ...info.prefs, protected: hints.suggestedProtected });
  sidebar.setProjects(projects, project);
  showToast(`Protected: ${names}`);
}

/** "+" on a project in the tree: a new chat there. */
/** "+" on a Bridge project folder: a fresh Bridge chat whose agent works in that folder. Null asks which folder first. */
async function newBridgeChatIn(folder: string | null) {
  folder ??= await api.pickFolder("Pick the folder the agent works in", project).catch(() => null);
  if (!folder || side !== "bridge") return;
  const held = heldDraft(folder);
  if (held) return showHeldDraft(held);
  loadToken++;
  const controller = createController({ side: "bridge", scope: folder });
  showController(controller);
  discardEmptyDrafts(controller.id);
}

async function newChatIn(path: string | null) {
  if (path === project) {
    openNewChat();
    return;
  }
  if (path === null) await closeProject();
  else await openProject(path);
}

/** A chat picked under another project: open that project, then the chat. */
async function openProjectThread(path: string | null, id: string) {
  if (path === project) {
    await loadThread(id, "code");
    return;
  }
  if (!(await readyToSwitchProject())) return;
  try {
    if (path === null) {
      await api.closeProject();
      project = null;
    } else {
      project = await api.openProject(path);
    }
    await showOpenedProject(id);
  } catch (error) {
    await refreshProjects();
    notifyError(String(error));
  }
}

async function openProjectBrowser(mode: BrowserMode) {
  await projectBrowser.open(mode, project);
}

async function openProject(path: string) {
  if (path === project) return;
  if (!(await readyToSwitchProject())) return;
  try {
    project = await api.openProject(path);
    await showOpenedProject();
  } catch (error) {
    // Most likely the folder moved: the list marks it so it can be found.
    await refreshProjects();
    notifyError(String(error));
  }
}

async function createProject(parent: string, name: string) {
  if (!(await readyToSwitchProject())) return;
  try {
    project = await api.createProject(parent, name);
  } catch (error) {
    const message = String(error);
    const marker = message.indexOf("exists:");
    if (marker < 0) {
      notifyError(message);
      return;
    }
    // The folder is already there: opening it as "new" used to happen without
    // a word, which hid the mix-up. Now the user decides.
    const openIt = await confirmAction({
      title: "That folder already exists",
      message: `${message.slice(marker + "exists:".length).trim()} Open it as the project instead? Nothing in it is changed.`,
      confirmLabel: "Open it",
      tone: "primary"
    });
    if (!openIt) return;
    try {
      project = await api.createProject(parent, name, true);
    } catch (again) {
      notifyError(String(again));
      return;
    }
  }
  await showOpenedProject();
}

/**
 * A template card on the welcome: a new project that starts as that site, shown
 * in the pane, with the box ready for what to change.
 */
async function startFromTemplate(id: string) {
  if (!(await readyToSwitchProject())) return;
  try {
    project = await api.createProjectFromTemplate(id);
  } catch (error) {
    notifyError(String(error));
    return;
  }
  await showOpenedProject();
  // The pane opens on the page and takes the focus; the box gets it back, ready for what to change.
  await previewPanel.previewProject();
  syncPanelState();
  showToast("Template ready - tell me what to change.");
  active?.chat.focusInput();
}

/** Close the open project: back to plain chats with no folder. */
async function closeProject() {
  if (!project) return;
  if (!(await readyToSwitchProject())) return;
  try {
    await api.closeProject();
    project = null;
    await showOpenedProject();
  } catch (error) {
    notifyError(String(error));
  }
}

async function renameProject(path: string, name: string) {
  try {
    projects = await api.renameProject(path, name);
    settings = await api.getSettings();
    sidebar.setProjects(projects, project);
    updateProjectContext();
    announcePhoneCatalog();
  } catch (error) {
    workspace.appendConsole("stderr", `Could not rename the project: ${String(error)}`);
    await refreshProjects();
  }
}

/**
 * Rename a project's folder on disk. Not while one of its chats is working:
 * the run is using that folder. Its chats, pin and name follow the new path.
 */
async function renameProjectFolder(info: ProjectInfo) {
  const busy = Array.from(controllers.values()).some(
    (controller) => controller.running && controller.scope === info.path
  );
  if (busy) {
    await confirmAction({
      title: "A chat is working in this project",
      message: "Its folder can be renamed once the chat is done, or after you stop it.",
      confirmLabel: "OK",
      tone: "primary"
    });
    return;
  }
  const parent = info.path.replace(/[\\/][^\\/]*$/, "");
  const name = await askText({
    title: "Rename the folder",
    message: `This renames the folder "${info.folder}" on disk. Chats in this project move with it.`,
    value: info.folder,
    confirmLabel: "Rename folder",
    validate: async (value) => {
      if (value.trim() === info.folder) return null;
      if (value.trim().toLowerCase() === info.folder.toLowerCase()) {
        return api.checkProjectName(null, value);
      }
      return api.checkProjectName(parent, value);
    }
  });
  if (!name || name === info.folder) return;
  try {
    const moved = await api.renameProjectFolder(info.path, name);
    const samePath = (a: string | null | undefined) =>
      Boolean(a && (IS_WINDOWS ? a.toLowerCase() === info.path.toLowerCase() : a === info.path));
    for (const controller of controllers.values()) {
      if (samePath(controller.scope)) {
        controller.scope = moved;
        if (controller.side === "bridge" && controller.persisted) void persistThread(controller, true);
      }
    }
    settings = await api.getSettings();
    if (project === info.path) {
      project = moved;
      updateProjectContext();
      await refreshThreads();
    }
    await refreshProjects();
  } catch (error) {
    await confirmAction({
      title: "The folder was not renamed",
      message: String(error),
      confirmLabel: "OK",
      tone: "primary"
    });
  }
}

/**
 * The project menu's safety settings: Verify before done (on / off), the test
 * command it runs, and the folders protected as live data.
 */
async function editProjectSafety(action: "verify" | "test-command" | "protect", info: ProjectInfo) {
  const prefs = info.prefs ?? { verify: false, testCommand: null, protected: [] };
  const hints = await api.projectSafetyHints(info.path);
  const save = async (next: typeof prefs) => {
    projects = await api.setProjectPrefs(info.path, next);
    sidebar.setProjects(projects, project);
  };
  if (action === "verify") {
    const verify = !prefs.verify;
    await save({ ...prefs, verify });
    if (!verify) {
      showToast("Verify before done is off for this project");
      return;
    }
    const tests = prefs.testCommand ?? hints.testCommand;
    showToast(
      tests
        ? `Verify before done is on - done will also run \`${tests}\` and check the repo`
        : "Verify before done is on - no test command found; set one with Test command..."
    );
    return;
  }
  if (action === "test-command") {
    const command = await askText({
      title: "Test command",
      message: `The command Verify before done runs in ${info.name} before a run may finish${
        hints.testCommand ? ` (detected: ${hints.testCommand})` : ""
      }. Type "auto" to go back to the detected one.`,
      value: prefs.testCommand ?? hints.testCommand ?? "",
      confirmLabel: "Save"
    });
    if (command === null) return;
    const testCommand = command.toLowerCase() === "auto" ? null : command;
    await save({ ...prefs, testCommand });
    showToast(testCommand ? `Test command set: ${testCommand}` : "Test command: detected automatically");
    return;
  }
  const folders = await editProtectedFolders({
    projectName: info.name,
    projectPath: info.path,
    current: prefs.protected,
    suggested: hints.suggestedProtected
  });
  if (folders === null) return;
  await save({ ...prefs, protected: folders });
  showToast(
    folders.length > 0
      ? `${folders.length} protected folder${folders.length === 1 ? "" : "s"} - changes there always ask first`
      : "No protected folders in this project"
  );
}

/**
 * The memory editors: what the agent keeps about this project, or about the
 * user across every project. Both ride along in every chat's instructions.
 */
async function editMemory(scope: "project" | "personal", info: ProjectInfo) {
  const path = scope === "project" ? info.path : null;
  const memory = await api.getMemory(scope, path);
  const also = memory.instructionsFile
    ? ` The AI also reads ${memory.instructionsFile} from the project folder.`
    : "";
  const text = await editNotes({
    title: scope === "project" ? `Project memory - ${info.name}` : "Personal memory",
    message:
      scope === "project"
        ? `Notes the AI reads at the start of every chat in ${info.name}. It adds to them when you say "remember...", and you can change them here.${also}`
        : `Notes about you and how you like to work, read in every chat and every project. The AI adds to them when you say "remember this for all projects".`,
    value: memory.text.trim(),
    limit: memory.limit
  });
  if (text === null) return;
  const kept = await api.setMemory(scope, path, text, memory.text);
  showToast(
    kept > 0
      ? `Memory saved - ${kept} note${kept === 1 ? "" : "s"} the AI added while you were editing ${kept === 1 ? "was" : "were"} kept`
      : text
        ? "Memory saved - new messages use it"
        : "Memory cleared"
  );
}

/** A project row's menu: pin, show, copy, remove, find a moved folder, close. */
async function runProjectAction(action: ProjectAction, info: ProjectInfo) {
  try {
    switch (action) {
      case "open":
        await openProject(info.path);
        return;
      case "pin":
      case "unpin":
        projects = await api.pinProject(info.path, action === "pin");
        sidebar.setProjects(projects, project);
        return;
      case "reveal":
        await api.revealPath(info.path);
        return;
      case "copy":
        await navigator.clipboard.writeText(info.path);
        return;
      case "delete": {
        const confirmed = await confirmAction({
          title: `Delete workspace “${info.name}”?`,
          message:
            "It is taken off your list in HORMACHUELOS. The folder and every file in it stay on your computer, untouched - Add workspace brings it back.",
          confirmLabel: "Delete workspace"
        });
        if (!confirmed) return;
        if (info.path === project) await closeProject();
        projects = await api.removeRecentProject(info.path);
        settings = await api.getSettings();
        sidebar.setProjects(projects, project);
        return;
      }
      case "remove":
        projects = await api.removeRecentProject(info.path);
        settings = await api.getSettings();
        sidebar.setProjects(projects, project);
        return;
      case "close":
        await closeProject();
        return;
      case "rename-folder":
        await renameProjectFolder(info);
        return;
      case "verify":
      case "test-command":
      case "protect":
        await editProjectSafety(action, info);
        return;
      case "project-memory":
        await editMemory("project", info);
        return;
      case "personal-memory":
        await editMemory("personal", info);
        return;
      case "locate": {
        const parent = info.path.replace(/[\\/][^\\/]*$/, "");
        const picked = await api.pickFolder(`Where is "${info.name}" now?`, parent || null);
        if (!picked) return;
        const moved = await api.relocateProject(info.path, picked);
        const samePath = (a: string | null | undefined) =>
          Boolean(a && (IS_WINDOWS ? a.toLowerCase() === info.path.toLowerCase() : a === info.path));
        for (const controller of controllers.values()) {
          if (samePath(controller.scope)) {
            controller.scope = moved;
            if (controller.side === "bridge" && controller.persisted) void persistThread(controller, true);
          }
        }
        settings = await api.getSettings();
        if (project === info.path) {
          project = moved;
          updateProjectContext();
          await refreshThreads();
        }
        await refreshProjects();
        return;
      }
    }
  } catch (error) {
    workspace.appendConsole("stderr", String(error));
    await refreshProjects();
  }
}

/**
 * Questions from delegated runs (Pi and Agentic mode's engine). Each chat has
 * its own line: a question waits only behind earlier questions from the same
 * chat, never behind another chat's, so every chat's card is there the moment
 * that chat is opened.
 */
const askQueues = new Map<string, PiUiRequest[]>();
/** The chats whose delegated question is on screen right now. */
const askOpenSessions = new Set<string>();

async function pumpAskQueue(session: string) {
  if (askOpenSessions.has(session)) return;
  const request = askQueues.get(session)?.shift();
  if (!request) {
    askQueues.delete(session);
    return;
  }
  askOpenSessions.add(session);
  syncSidebar();
  // The card docks above the composer of the chat whose run asked. A chat
  // that is not on screen keeps its card in its own pane until it is shown
  // again - never over another chat - with a marker in the sidebar.
  const anchor = session
    ? controllers.get(session)?.chat.composerBox ?? previewPanel.askAnchor(session)
    : null;
  void notifyQuestion(session, request.title || request.message || "A question from the running task");
  let answer;
  try {
    answer = await askUser(request, anchor);
  } finally {
    askOpenSessions.delete(session);
    syncSidebar();
  }
  try {
    await api.respondPiUi(request.id, answer);
  } catch (error) {
    workspace.appendConsole("stderr", String(error));
  }
  void pumpAskQueue(session);
}

listen<PiUiRequest>("pi-ui-request", (event) => {
  const session = event.payload.sessionId ?? "";
  const queue = askQueues.get(session) ?? [];
  queue.push(event.payload);
  askQueues.set(session, queue);
  syncSidebar();
  void pumpAskQueue(session);
});

/**
 * Questions from the app's own runs. Like the delegated ones, each chat has
 * its own line, so one unanswered question never holds back another chat's.
 * A stopped run's card is closed instead of left on screen for an answer
 * nobody can use.
 */
interface AgentAsk {
  session: string;
  id: string;
  questions: AskQuestion[];
  mode: string;
  /** A subagent's task, when a subagent asks. */
  origin: string | null;
  rememberScope: "project" | "personal";
}
const agentAsks = new Map<string, AgentAsk[]>();
/** The card on screen in each chat, so a phone's answer settles the same round. */
const agentAskOpen = new Map<
  string,
  { id: string; cancel: () => void; resolve: (answers: AskAnswers) => void }
>();

/**
 * The chats with a question waiting on the user right now. Their cards dock
 * above the asking chat's own composer, so a chat that is not on screen keeps
 * a marker in the sidebar instead of showing its question over another chat.
 */
function waitingSessions(): Set<string> {
  const waiting = new Set<string>();
  for (const [session, queue] of agentAsks) if (queue.length > 0) waiting.add(session);
  for (const session of agentAskOpen.keys()) waiting.add(session);
  for (const session of askOpenSessions) if (session) waiting.add(session);
  for (const [session, queue] of askQueues) if (session && queue.length > 0) waiting.add(session);
  return waiting;
}

/** Drop whatever is queued for a session and close its open dialog. */
function dismissAgentAsk(sessionID: string) {
  agentAsks.delete(sessionID);
  agentAskOpen.get(sessionID)?.cancel();
  syncSidebar();
}

/** The plain-language record of the decisions, kept for the transcript. */
function choiceRecord(questions: AskQuestion[], answers: AskAnswers): AnsweredPair[] {
  return questions.map((question, index) => {
    const reply = answers.answers[index];
    const said =
      reply && reply.values.length > 0 ? reply.values.join(", ") : "left to the agent";
    return {
      question: question.question.trim().replace(/[?.!]+$/, ""),
      answer: said
    };
  });
}

/**
 * Say a question is waiting when nobody can see it: the window is hidden,
 * minimised, in the tray or behind another app, or the asking chat is not the
 * one on screen. The taskbar button flashes and a system notification names
 * the chat, so a run never stalls in silence.
 */
async function notifyQuestion(session: string, question: string) {
  if (!questionNotificationsOn()) return;
  const title = chatTitleFor(session);
  await notifyAway(
    session,
    title ? `A question in “${title}”` : "HORMACHUELOS has a question",
    question.length > 140 ? `${question.slice(0, 137)}…` : question
  );
}

/**
 * Say a task is over when nobody was watching it finish, so a long run does
 * not end in silence. A run the user stopped needs no telling, and neither
 * does one with a queued message behind it: the chat goes straight on.
 */
function notifyRunEnded(session: string, kind: string) {
  if (kind === "cancelled" || !runNotificationsOn()) return;
  if ((controllers.get(session)?.queue.length ?? 0) > 0) return;
  const title = chatTitleFor(session);
  const failed = kind === "error";
  void notifyAway(
    session,
    failed
      ? title ? `A task stopped in “${title}”` : "A task stopped with a problem"
      : title ? `Finished: “${title}”` : "HORMACHUELOS finished a task",
    failed ? "Open the app to see what went wrong." : "Open the app to see the result."
  );
}

/** Two soft rising notes: a question is waiting or a task is done. */
function playAttentionChime() {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    for (const [at, freq] of [[0, 660], [0.14, 880]] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + at);
      gain.gain.setValueAtTime(0.001, now + at);
      gain.gain.linearRampToValueAtTime(0.12, now + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + at + 0.32);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + at);
      osc.stop(now + at + 0.34);
    }
    window.setTimeout(() => void ctx.close().catch(() => {}), 800);
  } catch {
  }
}

async function notifyAway(session: string, heading: string, body: string) {
  const onScreen = !document.hidden && document.hasFocus() && (!session || active?.id === session);
  if (onScreen) return;
  if (notifySoundOn()) playAttentionChime();
  try {
    await getCurrentWindow().requestUserAttention(UserAttentionType.Informational);
  } catch {
  }
  try {
    let allowed = await isPermissionGranted();
    if (!allowed) allowed = (await requestPermission()) === "granted";
    if (allowed) {
      sendNotification({ title: heading, body });
    }
  } catch {
  }
}

/** How a round ended, for the numbers the dashboard shows. */
function askOutcome(answers: AskAnswers, byPhone: boolean): string {
  if (byPhone) return "phone";
  if (answers.timedOut) return "timed_out";
  if (answers.cancelled) return "dismissed";
  const given = answers.answers.filter((reply) => !reply.skipped && reply.values.length > 0).length;
  if (given === 0) return "skipped";
  return given < answers.answers.length ? "partial" : "answered";
}

async function pumpAgentAsks(session: string) {
  if (agentAskOpen.has(session)) return;
  const ask = agentAsks.get(session)?.shift();
  if (!ask) {
    agentAsks.delete(session);
    syncSidebar();
    return;
  }
  // Claimed before the first await, so a second question arriving meanwhile
  // queues behind this one instead of opening a card of its own.
  const open = { id: ask.id, cancel: () => {}, resolve: (_answers: AskAnswers) => {} };
  agentAskOpen.set(session, open);
  // The card docks above the composer of the chat that asked: its own
  // side-chat tab when the run lives there, the main chat otherwise.
  const anchor =
    controllers.get(ask.session)?.chat.composerBox ?? previewPanel.askAnchor(ask.session);
  const title = chatTitleFor(ask.session);
  const origin = [title && `From “${title}”`, ask.origin && `A subagent asks · ${ask.origin}`]
    .filter(Boolean)
    .join(" · ");
  const waitMinutes = (await api.getSettings().catch(() => null))?.askWaitMinutes ?? 0;
  const handle = askQuestions(ask.questions, {
    anchor,
    origin,
    rememberScope: ask.rememberScope,
    waitMinutes
  });
  let byPhone = false;
  open.cancel = handle.cancel;
  open.resolve = (answers) => {
    byPhone = true;
    handle.resolve(answers);
  };
  controllers.get(ask.session)?.chat.setWaiting("answer");
  syncSidebar();
  void notifyQuestion(ask.session, ask.questions[0]?.question ?? "");
  const shownAt = Date.now();
  const answers = await handle.answered;
  controllers.get(ask.session)?.chat.setWaiting(null);
  agentAskOpen.delete(ask.session);
  // The question is settled: the row's waiting marker comes off now, not
  // on the next unrelated sidebar paint.
  syncSidebar();
  const controller = controllers.get(ask.session);
  if (controller && !answers.cancelled) {
    controller.chat.addNotice({
      kind: "answered",
      title: answers.timedOut ? "No answer in time - the recommended choice was used" : "You answered",
      lines: [],
      answered: choiceRecord(ask.questions, answers)
    });
  } else if (!answers.cancelled) {
    // A side-chat run: its record belongs to its own tab.
    previewPanel.addAnswered(ask.session, choiceRecord(ask.questions, answers));
  }
  try {
    await api.agentAnswer(ask.id, answers);
  } catch (error) {
    workspace.appendConsole("stderr", String(error));
  }
  void reportAsk({
    mode: ask.mode,
    questions: ask.questions.length,
    withOptions: ask.questions.some((question) => question.options.length > 0),
    withPreview: ask.questions.some((question) => question.options.some((option) => option.preview)),
    outcome: askOutcome(answers, byPhone),
    remembered: answers.answers.filter((reply) => reply.remember).length,
    ms: Date.now() - shownAt
  }).catch(() => {});
  void pumpAgentAsks(ask.session);
}

/**
 * Approval cards. Under "Ask for approval" or "Approve for me" a step the
 * level covers waits here for the user's yes (see approval.rs). The card shows
 * at this PC; a Bridge chat's also shows on the paired phone while Bridge
 * messages from the phone are on (syncPhoneConfirm). "Always allow in this
 * chat" lets that kind of step run for the rest of the chat without asking again.
 */
interface RemoteConfirm {
  id: string;
  /** The id the phone sees, new for every card: an agent's own ids start over
   *  with each process, and an old tap must never answer a newer step. */
  phoneId: string;
  session: string;
  tool: string;
  /** The card's title, in plain words ("Run a command"). */
  title: string;
  target: string;
  /** False on risky and protected cards: they ask every time. */
  remember: boolean;
}

/** The chat a card belongs to, by its title, so several running chats'
 *  cards are told apart. Empty when the chat has no title yet. */
function chatTitleFor(session: string): string {
  return controllers.get(session)?.title?.trim() ?? "";
}

const remoteConfirms: RemoteConfirm[] = [];
/** The card on screen now (taken off `remoteConfirms` while it waits). */
let remoteConfirmShown: RemoteConfirm | null = null;
let remoteConfirmBusy = false;
let remoteConfirmOpen: {
  session: string;
  id: string;
  close: () => void;
  answer: (allow: boolean, remember: boolean) => void;
} | null = null;
/** The chat whose approval card is on screen now (the sidebar's "Needs you"). */
let confirmingSession: string | null = null;

/** Chats blocked on the user's OK: the card on screen and the ones queued. */
function approvalSessions(): Set<string> {
  const sessions = new Set(remoteConfirms.map((confirm) => confirm.session));
  if (confirmingSession) sessions.add(confirmingSession);
  return sessions;
}

/** The run that asked is gone: close its card without answering anything. */
function dismissRemoteConfirms(sessionID: string) {
  for (let index = remoteConfirms.length - 1; index >= 0; index--) {
    if (remoteConfirms[index]?.session === sessionID) remoteConfirms.splice(index, 1);
  }
  if (remoteConfirmShown?.session === sessionID) remoteConfirmShown = null;
  if (remoteConfirmOpen?.session === sessionID) remoteConfirmOpen.close();
  syncPhoneConfirm(sessionID);
  syncSidebar();
}

/** A step still waiting for a yes, on screen or queued, by the id the phone was shown. */
function waitingConfirmForPhone(phoneId: string): RemoteConfirm | undefined {
  return [remoteConfirmShown, ...remoteConfirms].find((item) => item?.phoneId === phoneId) ?? undefined;
}

/**
 * The phone's copy of the step a Bridge chat waits on: its oldest, while
 * Bridge messages from the phone are on, so the person can answer it there.
 * Code chats keep their cards on this screen only.
 */
/** A Bridge chat whose cards the phone may answer: the switch is on and its agent is not a third-party tool. */
function phoneMayAnswer(controller: ChatController): boolean {
  if (!phoneBridgeAllowed()) return false;
  const agent = bridgeAgentOf(controller);
  return !!agent && bridgePhoneOk(agent.driver ?? agent.id);
}

function syncPhoneConfirm(session: string): void {
  const controller = controllers.get(session);
  if (controller?.side !== "bridge") {
    remoteNoteConfirm(session, null);
    return;
  }
  const next = phoneMayAnswer(controller)
    ? [remoteConfirmShown, ...remoteConfirms].find((item) => item?.session === session)
    : undefined;
  remoteNoteConfirm(
    session,
    next
      ? {
          id: next.phoneId,
          title: next.title || "Change something on this computer",
          target: next.target ?? "",
          agent: bridgeAgentOf(controller)?.name ?? "The coding agent"
        }
      : null
  );
  publishThreadNow(controller);
}

async function pumpRemoteConfirms() {
  if (remoteConfirmBusy) return;
  remoteConfirmBusy = true;
  try {
    while (remoteConfirms.length > 0) {
      const confirm = remoteConfirms.shift()!;
      remoteConfirmShown = confirm;
      controllers.get(confirm.session)?.chat.setWaiting("approval");
      confirmingSession = confirm.session;
      syncSidebar();
      const choice = await askForRemoteStep(confirm).finally(() => {
        confirmingSession = null;
        syncSidebar();
      });
      controllers.get(confirm.session)?.chat.setWaiting(null);
      remoteConfirmOpen = null;
      if (remoteConfirmShown === confirm) remoteConfirmShown = null;
      syncPhoneConfirm(confirm.session);
      try {
        await api.agentConfirm(confirm.id, choice.allow, choice.remember);
      } catch (error) {
        workspace.appendConsole("stderr", String(error));
      }
      chromePanelSend({ kind: "confirm_done", id: confirm.id });
    }
  } finally {
    remoteConfirmBusy = false;
  }
}

function askForRemoteStep(
  confirm: RemoteConfirm
): Promise<{ allow: boolean; remember: boolean }> {
  return new Promise((settle) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    const modal = document.createElement("div");
    modal.className = "modal confirm-modal";

    const header = document.createElement("div");
    header.className = "modal-header";
    const title = document.createElement("h2");
    title.textContent = "Allow this step?";
    header.appendChild(title);
    modal.appendChild(header);

    const lead = document.createElement("p");
    lead.className = "confirm-lead";
    const ctrl = controllers.get(confirm.session);
    const chat = chatTitleFor(confirm.session);
    if (ctrl?.side === "bridge") {
      const agentName = bridgeAgents.find((a) => a.id === ctrl.bridgeAgent)?.name ?? ctrl.bridgeAgent ?? "The coding agent";
      const where = folderLabel(ctrl.bridgeCopy ?? ctrl.scope);
      lead.textContent = `${agentName} in “${chat || "this chat"}” (${ctrl.bridgeCopy ? `copy of ${where}` : where}) wants to do this:`;
    } else {
      lead.textContent = chat
        ? `The AI wants to do this in “${chat}”:`
        : "The AI wants to do this:";
    }
    modal.appendChild(lead);

    const step = document.createElement("div");
    step.className = "confirm-step";
    const what = document.createElement("strong");
    what.textContent = confirm.title || "Change something on this computer";
    step.appendChild(what);
    if (confirm.target) {
      const target = document.createElement("code");
      target.className = "confirm-target";
      target.textContent = confirm.target;
      step.appendChild(target);
    }
    modal.appendChild(step);

    const note = document.createElement("p");
    note.className = "confirm-note";
    const level = APPROVALS.find((item) => item.id === normalApproval(settings?.approval));
    note.textContent =
      confirm.title === "Use your screen, mouse and keyboard"
        ? "Your message did not ask the AI to use your screen, so it asks first, whatever you chose in the mode menu. Allow once covers the rest of this reply."
        : `It waits until you answer. You chose “${level?.label ?? "Approve for me"}” - change it any time in the mode menu under the message box.`;
    modal.appendChild(note);

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const allowOnce = document.createElement("button");
    allowOnce.className = "btn primary";
    allowOnce.textContent = "Allow once";
    const allowReply = document.createElement("button");
    allowReply.className = "btn secondary";
    allowReply.textContent = "Always allow in this chat";
    const deny = document.createElement("button");
    deny.className = "btn danger";
    deny.textContent = "Deny";
    allowReply.hidden = !confirm.remember;
    actions.append(allowOnce, allowReply, deny);
    modal.appendChild(actions);
    overlay.appendChild(modal);

    let done = false;
    const finish = (allow: boolean, remember: boolean) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      settle({ allow, remember });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false, false);
      }
    };
    allowOnce.addEventListener("click", () => finish(true, false));
    allowReply.addEventListener("click", () => finish(true, true));
    deny.addEventListener("click", () => finish(false, false));
    document.addEventListener("keydown", onKey, true);

    remoteConfirmOpen = {
      session: confirm.session,
      id: confirm.id,
      close: () => finish(false, false),
      answer: finish
    };
    document.body.appendChild(overlay);
    allowOnce.focus();
  });
}

/** A motion-video run's scene: video/run-<id>/scene.html. */
const SCENE_FILE = /(^|[\\/])video[\\/]run-[^\\/]+[\\/]scene\.html$/i;

/** The steps that write a scene, by call id, until their result lands. */
const sceneWrites = new Map<string, string>();

/**
 * Live preview: the steps that change files in the open project, by call id,
 * and the web page each one wrote ("" for any other change). When one lands,
 * the preview reloads (coalesced, since a run writes many files in a row); the
 * first page a run writes opens in the preview by itself, once per chat - that
 * page, not the project's homepage, which may have nothing to do with the task.
 */
const FILE_CHANGES = new Set(["write_file", "edit_file", "delete_path", "move_path", "copy_path", "make_dir"]);
const fileChanges = new Map<string, string>();
const livePreviewOpened = new Set<string>();
let liveRefreshTimer: number | undefined;
let workspaceFilesTimer: number | undefined;
function noteFileChange(controller: ChatController, id: string, name: string, args: any) {
  if (!FILE_CHANGES.has(name) || controller.scope !== project) return;
  // A move or copy makes its page at `to`; a deleted page is nothing to show.
  const path = String(args?.to ?? args?.path ?? "").trim();
  fileChanges.set(id, name !== "delete_path" && /\.html?$/i.test(path) ? path : "");
}
function fileChangeLanded(controller: ChatController, id: string, ok: boolean) {
  if (!fileChanges.has(id)) return;
  const wrotePage = fileChanges.get(id) ?? "";
  fileChanges.delete(id);
  if (!ok) return;
  window.clearTimeout(liveRefreshTimer);
  liveRefreshTimer = window.setTimeout(() => void previewPanel.refreshProjectPages(), 500);
  window.clearTimeout(workspaceFilesTimer);
  workspaceFilesTimer = window.setTimeout(() => void workspace.refreshFiles(), 500);
  // A battle side builds in its own copy, not the open project: its page is
  // the bar's eye button, never the project's own index.html.
  // A panel the user closed stays closed; the page is one click away.
  if (wrotePage && !livePreviewOpened.has(controller.id) && !isBattleSide(controller) && !previewPanel.closedByUser) {
    livePreviewOpened.add(controller.id);
    void previewPanel.previewProjectFile(wrotePage);
  }
}

/** The scene a step writes - by hand, copied from a template, or saved from a block - if it writes one. */
function sceneWritten(name: string, args: any): string | null {
  const path =
    name === "write_file" || name === "edit_file"
      ? args?.path
      : name === "copy_path" || name === "move_path"
        ? args?.to
        : name === "use_skill"
          ? args?.save
          : null;
  return typeof path === "string" && SCENE_FILE.test(path.trim()) ? path.trim() : null;
}

listen<AgentEvent>("agent-event", (event) => {
  const payload = event.payload;
  if (SEALS_SEND.has(payload.kind))
    controllers.get(payload.session_id)?.chat.sealSend();
  if (payload.kind === "reconnecting") void refreshProviderKey(true);
  // The account is waiting on this PC's usage report: send it now, so the
  // next attempt goes through instead of reconnecting until the next refresh.
  if (payload.kind === "reconnecting" && payload.reason.startsWith("Syncing your usage")) {
    void usagePanel.refresh(true);
  }
  // The gateway refused this PC's sign-in token: the session ended elsewhere.
  // Renew it (the run adopts the new one) or, when it is gone, sign out here,
  // which shows the sign-in screen and stops the run.
  if (payload.kind === "reconnecting" && payload.cause === "signin") void renewRefusedToken();
  if (payload.kind === "key_rejected") {
    void refreshProviderKey(true);
    void reportRejectedKey(payload.provider, payload.key_tail, payload.detail).catch(() => {});
    return;
  }
  // Only the Code side owns computer use, phone relay, Chrome panel, and HORMACHUELOS usage/keys (C12).
  const eventController = controllers.get(payload.session_id);
  const chatSession = eventController?.side === "chat";
  const codeSession = eventController?.side === "code";
  // The agent needs the PC itself while computer use is limited to the
  // preview window: the "Activate software's full power" popup. The step still
  // goes on to the chat below, so its row shows.
  if (payload.kind === "tool_call" && payload.name === "request_full_power" && !payload.parent_id && codeSession) {
    offerFullPower(payload.session_id, payload.arguments);
  }
  // Captions for computer use: with full power on, the takeover frame shows
  // and reads them while it drives the PC (the chat is out of sight); steps
  // in the preview window are read aloud by this window (cu-voice.ts), with
  // or without full power. A run that only chats or edits never talks.
  if (codeSession) feedCaption(payload);
  // A question from the app's own run: the run waits on the popup, so this is
  // handled before any routing - side-chat tabs included.
  if (payload.kind === "ask") {
    const queue = agentAsks.get(payload.session_id) ?? [];
    queue.push({
      session: payload.session_id,
      id: payload.id,
      questions: payload.questions,
      mode: payload.mode ?? "default",
      origin: payload.origin ?? null,
      rememberScope: payload.remember_scope ?? "personal"
    });
    agentAsks.set(payload.session_id, queue);
    // The Chrome panel points at the app, where the question waits.
    if (codeSession && chromePanelShows(payload.session_id)) chromePanelSend({ kind: "ask", threadId: payload.session_id });
    // A paired phone sees the same question and may answer it from there.
    if (codeSession) {
      remoteNoteAsk(payload.session_id, { id: payload.id, questions: payload.questions });
      phonePreviewNoteAsk(payload.session_id);
    }
    syncSidebar();
    void pumpAgentAsks(payload.session_id);
    return;
  }
  // A step waiting for the user's yes under the approval level. The card
  // shows here; a Bridge chat's also goes to the phone while it may type
  // there (Bridge messages from my phone), and a yes from either answers it.
  if (payload.kind === "confirm") {
    remoteConfirms.push({
      session: payload.session_id,
      id: payload.id,
      phoneId: crypto.randomUUID(),
      tool: payload.tool,
      title: payload.title ?? "",
      target: payload.target,
      remember: payload.remember !== false
    });
    // The Chrome panel showing this chat gets the same card.
    if (codeSession && chromePanelShows(payload.session_id)) {
      chromePanelSend({
        kind: "confirm",
        threadId: payload.session_id,
        id: payload.id,
        title: payload.title ?? "",
        target: payload.target
      });
    }
    if (eventController?.side === "bridge" && phoneMayAnswer(eventController)) {
      syncPhoneConfirm(payload.session_id);
      phonePreviewNoteAsk(payload.session_id);
    }
    syncSidebar();
    void pumpRemoteConfirms();
    return;
  }
  // A run that ended can no longer use an answer: close its dialog rather than
  // leave it waiting for a run that is gone.
  if (
    payload.kind === "completed" ||
    payload.kind === "cancelled" ||
    payload.kind === "error"
  ) {
    dismissAgentAsk(payload.session_id);
    dismissRemoteConfirms(payload.session_id);
    phonePreviewRunEnded(payload.session_id, payload.kind);
    if (codeSession) {
      remoteClearAsk(payload.session_id);
      // Any run that ended may have spent free Haiku time, or been refused for
      // the lack of it: the timer reads the day again.
      void refreshFreeHaiku();
    }
  }
  // Free Haiku's refusals reach a transcript as the gateway's own sentence,
  // without the engine's "is busy (429):" wrapper around it.
  if (payload.kind === "error") {
    const said = freeHaikuRefusal(payload.message);
    if (said) payload.message = said;
  }
  // A run the plan window stopped: side-chat tabs carry no empty-window
  // divider, so they get the plain line; the main chat's divider is drawn by
  // the terminal refresh below. Either way the engine's raw message never
  // reaches a transcript.
  if (payload.kind === "error" && payload.message === LIMIT_STOP_MESSAGE) {
    if (
      previewPanel.handleEvent(payload.session_id, {
        kind: "error",
        session_id: payload.session_id,
        message: "Usage limit reached - your AI usage is spent until the window resets."
      } as AgentEvent)
    ) {
      return;
    }
  }
  // Console output belongs to the inspector, not to any one chat (including side-chat runs).
  if (payload.kind === "console_line") {
    // Lines arrive batched, joined with newlines (agent.rs queue_chunk).
    for (const line of payload.line.split("\n")) workspace.appendConsole(payload.stream, line);
    return;
  }
  // Side-chat tabs own their session ids; hand their events over before the
  // main-chat routing can discard them.
  if (previewPanel.handleEvent(payload.session_id, payload)) {
    if (payload.kind === "error") {
      const side = previewPanel.chatOf(payload.session_id);
      if (side && isFreeHaikuStop(payload.message)) showFreeHaikuNotice(side, payload.message, null);
      else if (side && payload.code && !errorExplained(payload.message)) {
        showRunErrorNotice(side, payload.code, payload.message, null);
      }
    }
    return;
  }
  const controller = controllers.get(payload.session_id);
  if (!controller) return;
  const runEnded =
    payload.kind === "completed" || payload.kind === "cancelled" || payload.kind === "error";
  if (runEnded) battleRunEnded(controller, payload.kind);
  // A Bridge agent's bare /compact card lands just after its reply closed.
  const lateCard = controller.side === "bridge" && payload.kind === "compacted";
  if (!controller.running && !runEnded && !lateCard) {
    controller.running = true;
    controller.chat.setRunning(true);
    syncSidebar();
  }
  switch (payload.kind) {
    case "tool_call": {
      // Scenes, file changes and the workspace's activity are not on Chat side; sceneWrites/showScene is Code-only.
      if (chatSession) break;
      if (codeSession) {
        const scene = sceneWritten(payload.name, payload.arguments);
        if (scene) sceneWrites.set(payload.id, scene);
      }
      noteFileChange(controller, payload.id, payload.name, payload.arguments);
      break;
    }
    case "tool_result":
      if (chatSession) {
        // The engine marks a step that read this PC; from then on the chat
        // runs as one that has, and stays so (it is saved with the chat).
        if (payload.read_local === true) controller.readLocal = true;
        scheduleUsageRefresh();
        break;
      }
      // A motion-video scene the step wrote plays live in the chat's pane.
      if (codeSession && sceneWrites.has(payload.id)) {
        const scene = sceneWrites.get(payload.id) ?? "";
        sceneWrites.delete(payload.id);
        if (payload.ok) void previewPanel.showScene(controller.id, scene);
      }
      fileChangeLanded(controller, payload.id, payload.ok);
      // Each tool result follows a model call, so usage has moved; the refresh
      // itself is coalesced because a fast run produces many of these.
      if (codeSession) scheduleUsageRefresh();
      break;
    case "context_tokens":
      // One reading per model call: it feeds the composer's meter and arms
      // auto-compact once the window fills.
      controller.contextUsage = { tokens: payload.tokens, model: payload.model };
      break;
    case "compacted": {
      // A Bridge agent folds its own history; nothing here rebuilds it.
      if (controller.side === "bridge") break;
      // The run folded the old history into a summary; remember where the
      // verbatim tail starts so later sends rebuild the same shape.
      const base = controller.compactBase ?? 0;
      controller.compactAsked = undefined;
      controller.compactMissedAt = undefined;
      controller.compact = {
        dropCount: base + payload.dropped - (base > 0 ? 1 : 0),
        summary: payload.summary,
        atMs: Date.now()
      };
      void persistThread(controller);
      break;
    }
    case "steered": {
      // The handed-over message reached the model, which reads it at this step:
      // it leaves the pending list and takes its place in the transcript as a
      // real user turn. The reply that was streaming is finished here and the
      // reply that follows is a fresh answer to this message.
      const item = controller.queue.find((queued) => queued.id === payload.id);
      controller.queue = controller.queue.filter((queued) => queued.id !== payload.id);
      controller.chat.setQueue(controller.queue);
      controller.chat.finishOpenReply();
      controller.chat.addUser(payload.text, item?.attachments ?? []);
      controller.updatedMs = Date.now();
      break;
    }
    case "steer_returned": {
      // Too late to be read: the row goes back to plain waiting, and the
      // queue's own drain sends it as its own run.
      const item = controller.queue.find((queued) => queued.id === payload.id);
      if (item) item.sending = false;
      controller.chat.setQueue(controller.queue);
      // The run may have ended before this came back: its own drain then saw
      // the row still on its way and left it, and nothing else would send it.
      if (!controller.running) void drainQueue(controller);
      break;
    }
    case "completed":
    case "cancelled": {
      const isCode = controller.side === "code";
      // The goal's done or blocked line counts only for the goal this run was
      // sent under: a goal set while it ran is not the old run's to close.
      const goal = isCode ? controller.goal : undefined;
      const mark =
        payload.kind === "completed" && goal && goal === controller.runGoal && goal.status !== "done"
          ? controller.chat.consumeGoalMark()
          : null;
      if (goal && mark === "done") {
        // A reply that ends with the goal's done line achieves the objective:
        // the marker is trimmed away and the bar flips to Done.
        goal.status = "done";
        controller.chat.setGoal(goal);
        showToast("Goal achieved");
        // The Done bar stays just long enough to be seen, then gets out of
        // the way - unless the person already moved on to something else.
        window.setTimeout(() => {
          if (controller.goal === goal && goal.status === "done") closeGoal(controller);
        }, GOAL_DONE_LINGER_MS);
      }
      if (mark === "blocked") showToast("The goal needs your answer - reply to carry it on");
      // An active goal takes the next turn by itself - but only once the
      // person's own queued messages have gone, only after a run that finished
      // on its own (a stop or an error means stop), and never past a reply
      // that waits on the person.
      const goalNext =
        controller.running &&
        payload.kind === "completed" &&
        mark !== "blocked" &&
        controller.queue.length === 0 &&
        planGoalContinuation(controller);
      // A phone prompt that was waiting on this run settles here - unless the
      // chat already has more queued or its goal carries on, in which case it
      // waits for that work.
      if (publishesToPhone(controller.side, controller.ephemeral)) {
        remoteFinishCommands(controller.id, true, null, controller.queue.length === 0 && !goalNext);
      }
      // The closing words of the run go out to a paired phone right away, so
      // it shows the same final answer the desk is about to draw.
      if (payload.kind === "completed") {
        if (isCode) remoteNoteSummary(controller.id, payload.summary);
        void offerNextPrompt(controller, payload.summary ?? "");
      }
      if (controller.side === "chat") finishPendingDocEdit(controller, payload.kind === "completed");
      if (controller.running) {
        controller.running = false;
        controller.chat.setRunning(false);
        syncSidebar();
        // A goal begun from the phone keeps the phone's approval gate on every
        // turn it takes by itself.
        if (goalNext) {
          controller.queue.push({
            id: crypto.randomUUID(),
            text: GOAL_CONTINUE_PROMPT,
            attachments: [],
            remote: controller.runRemote,
            quiet: true
          });
        }
        // Whatever was typed while this chat ran goes next (Bridge drains in submitBridgePrompt finally after session id updates).
        if (!controller.bridgeRunActive) void drainQueue(controller);
      }
      if (controller.side !== "bridge") {
        cancelUsageRefresh();
        void usagePanel.refresh(true);
        void refreshProviderKey(true);
      }
      break;
    }
    case "error": {
      if (controller.side === "bridge") controller.bridgeTurnErrored = true;
      // A sorted error gets its card; the phone gets the same plain words.
      const card = payload.code && !errorExplained(payload.message) ? runErrorCard(payload.code, payload.message) : null;
      if (publishesToPhone(controller.side, controller.ephemeral)) {
        remoteFinishCommands(
          controller.id,
          false,
          payload.message === LIMIT_STOP_MESSAGE
            ? "Usage limit reached - the account's window is spent until it resets."
            : card
              ? `${card.title}. ${card.line}`
              : payload.message,
          true
        );
      }
      if (controller.side === "chat") finishPendingDocEdit(controller, false);
      if (controller.running) {
        controller.running = false;
        controller.chat.setRunning(false);
        syncSidebar();
        // What was typed while this chat ran still goes next: a failed run
        // used to leave its queue waiting until the person sent something
        // else. Not after a stop that the next run would hit the same way -
        // a spent window, a full free model, no plan.
        const blocked =
          payload.message === LIMIT_STOP_MESSAGE ||
          payload.message === FUSION_FULL_MESSAGE ||
          /plan is required/i.test(payload.message ?? "") ||
          freeHaikuRefusal(payload.message) !== null ||
          runErrorBlocks(payload.code);
        if (!blocked && !controller.bridgeRunActive) void drainQueue(controller);
      }
      if (controller.side !== "bridge") {
        cancelUsageRefresh();
        void usagePanel.refresh(true);
        if (payload.message === FUSION_FULL_MESSAGE) showFusionFullNotice(controller);
        if (isFreeHaikuStop(payload.message)) showFreeHaikuNotice(controller.chat, payload.message, () => startNewThread());
        if (card && payload.code) showRunErrorNotice(controller.chat, payload.code, payload.message, () => startNewThread());
        if (payload.message === LIMIT_STOP_MESSAGE && controller !== active) {
          // The divider belongs to the chat that stopped, which may be a
          // background one; the panel's summary push reaches the active chat.
          void api.usageSummary().then((summary) => {
            const hits = limitHits(summary);
            if (hits.length > 0) showLimitNotice(controller, hits);
          });
        }
        void refreshProviderKey(true);
      }
      break;
    }
  }
  if (runEnded) noteRunSettled(payload.session_id, payload.kind);
  if (runEnded) notifyRunEnded(payload.session_id, payload.kind);
  // The chat's own picture takes the event first. Saving before it would hand
  // the phone a copy that still shows the thought open and the tool rows
  // running, which reads as a desk that has not finished.
  controller.chat.handleEvent(payload);
  // A phone watching the screen hears each step, and may follow it there.
  if (payload.kind === "tool_call" && publishesToPhone(controller.side, controller.ephemeral)) {
    screenShareNoteStep(
      payload.name,
      payload.arguments,
      stepLabel({ kind: "tool", id: payload.id, name: payload.name, args: payload.arguments ?? {}, status: "running" } as any)
    );
  }
  if (!chatSession && controller === active && (payload.kind === "tool_result" || runEnded)) {
    workspace.notifyChanges();
  }
  if (runEnded) {
    // The run is over: that finished copy goes out now, not on the save timer.
    // This is the difference between a phone that stops when the desk does and
    // one that keeps "Thinking" for seconds - or forever, if the later save is
    // the one that goes missing. The snapshot still yields once first: a queued
    // message may already be mid-send, and its run must not wait behind the
    // copy being written.
    cancelScheduledPersist(controller);
    const settled = controller;
    window.setTimeout(() => void persistThread(settled, true), 0);
  } else {
    // Keep the stored transcript close to what is on screen mid-run.
    schedulePersist(controller);
    if (PHONE_STEP_KINDS.has(payload.kind)) publishThreadNow(controller);
    // The panel reads along as the reply streams, not only step by step.
    publishToChrome(controller);
  }
});

/**
 * The window starts hidden so a slow WebView2 start can never be seen as a
 * frozen, "(Not Responding)" window. It is revealed once the UI is filled in,
 * with a timer as a backstop in case startup never finishes.
 *
 * A `--tray` launch (Start with Windows) is the exception: there the window
 * stays hidden on purpose, and the tray icon opens it when asked.
 */
let windowShown = false;
let startedInTray = false;
function revealWindow() {
  if (windowShown || startedInTray) return;
  windowShown = true;
  const appWindow = getCurrentWindow();
  void appWindow.show().catch(() => {});
  void appWindow.setFocus().catch(() => {});
}

/**
 * With "keep running in the tray" on (the default), the window's close button
 * hides the window instead of ending the process, so a paired phone keeps a
 * machine to talk to. Turning the setting off restores the old behaviour, and
 * the tray icon's Quit is how the app really ends.
 */
function setUpCloseToTray() {
  const appWindow = getCurrentWindow();
  void appWindow.onCloseRequested((event) => {
    if (!(settings?.keepRunningInTray ?? true)) return;
    // preventDefault must run before the async hide, or the window closes.
    event.preventDefault();
    void appWindow.hide().catch(() => {});
  });
}

async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const value = await work();
  void api.debugLog(`${label} took ${Math.round(performance.now() - started)}ms`);
  return value;
}

async function init() {
  bootMark("js: module ready");
  try {
    startedInTray = await timed("ipc startedInTray", () => api.startedInTray());
    settings = await timed("ipc getSettings", () => api.getSettings());
    setDiagramsOn(settings.diagrams !== false);
    applyTheme(settings.theme ?? "light");
    modelPicker.setSelection({ provider: settings.provider, model: settings.model });
    modePicker.setSelection(settings.agentMode ?? "none");
    modePicker.setApproval(settings.approval);
    syncTranscriptMode(settings.agentMode ?? "none");
    modelPicker.setEffort(codeEffortFor(settings.provider, settings.model));
    modelPicker.setFast(settings.fastMode ?? false);
    modelPicker.setFusion(settings.fusion ?? false);
    // The phone's picker mirrors this desk's menu; the row gets it on sign-in.
    announcePhoneCatalog();
    setUpCloseToTray();
    void refreshAnnouncement();
    watchAppAnnouncement((row) => announcementBar.update(row, { live: true }));
    previewPanel.setModel(settings.provider, settings.model);
    project = await timed("ipc currentProject", () => api.currentProject());
    updateProjectContext();
    await timed("ipc projectList", () => refreshProjects());
    await timed("ipc listThreads", () => refreshThreads());
    await timed("ipc chatGroups", () => refreshChatGroups());
    await timed("ipc listThreads chat", () => refreshThreads("chat"));
    // The app can open on the Bridge side: its list is read now too, or it shows "No chats yet".
    await timed("ipc listThreads bridge", () => refreshThreads("bridge"));
    await timed("ipc usageSummary", () => usagePanel.refresh(true));
    // A fresh chat is ready immediately; sending in it saves it as a thread.
    startNewThread();
    // Watch for updates in the background. A newer version shows up as a
    // small pill in the header ("Update → 0.1.50"); nothing interrupts the
    // work on its own.
    startUpdateWatch((version) => {
      updatePillVersion.textContent = `→ ${version}`;
      updatePill.title = `Update to v${version}`;
      updatePill.hidden = false;
    }, paintUpdatePill);
    void warnIfUnsupported();
    // A Linux Wayland desktop stops a run with its own shortcut, not plain
    // Esc, and shows its own sign instead of the frame: the cards below say so.
    if (IS_LINUX) void api.fullControlStatus().then(learnControl).catch(() => {});
    // One-time: the full-potential card. It is shown once, after the window is
    // on screen, and the answer is remembered either way - Settings keeps the
    // switch for every later change of mind.
    const showFullControlCard = () => {
      showControlCard({
        onEnable: () => api.enableFullControl(),
        onClose: (enabled) => {
          if (settings) {
            settings.controlPrompted = true;
            if (enabled) settings.fullControl = true;
          }
          void api.controlPromptSeen().catch(() => {});
        }
      });
    };
    // Full potential is Windows-only for now: a Mac or Linux PC never asks.
    const controlUnanswered = () => HAS_DESKTOP_CONTROL && !(settings?.controlPrompted ?? false);
    // "Try computer use" saved its errand before Windows restarted the app for
    // full potential: the fresh copy sends it, once.
    const pendingTry = takePendingTry();
    // The agent asked for full power and Windows restarted the app to grant
    // it: reopen that chat and continue its request there.
    const resume = takeFullPowerResume();
    if (resume && !startedInTray) {
      window.setTimeout(() => {
        void loadThread(resume.chatId, "code")
          .then(codeChat)
          .then((target) => {
            if (target) void submitPrompt(target, resume.text);
          });
      }, 1200);
    } else if (pendingTry && !startedInTray) {
      window.setTimeout(() => {
        void codeChat().then((target) => {
          if (target) void submitPrompt(target, pendingTry);
        });
      }, 1200);
    } else if (!startedInTray && !tourSeen()) {
      // The first launch on this PC is the welcome tour's, after a sign-in;
      // the cards below wait for the next launch.
      afterCover(startWelcomeTour);
    } else if (!startedInTray && HAS_DESKTOP_CONTROL && !announcementSeen()) {
      // A new install meets computer use first; the full-potential card only
      // follows if the welcome was closed without answering it.
      window.setTimeout(() => {
        showComputerUseAnnouncement({
          onTry: tryComputerUse,
          onTryInPreview: () => {
            void codeChat().then((target) => {
              if (target) void submitPrompt(target, TRY_COMPUTER_USE_PROMPT);
            });
          },
          onClose: () => {
            if (controlUnanswered()) window.setTimeout(showFullControlCard, 400);
          }
        });
      }, 800);
    } else if (
      !startedInTray && !modelAnnouncementSeen() &&
      accessModels !== null &&
      (accessModels.length === 0 || accessModels.includes(ANNOUNCED_MODEL))
    ) {
      // One card per launch: a new install gets the computer-use welcome above
      // and meets the new model on its next start. An account that does not
      // carry the name - the free tier - never sees the card at all.
      window.setTimeout(() => {
        showModelAnnouncement({
          onUse: () => {
            void changeModel({ provider: HOUSE_PROVIDER, model: ANNOUNCED_MODEL });
          },
          onClose: () => {
            if (controlUnanswered()) window.setTimeout(showFullControlCard, 400);
          }
        });
      }, 800);
    } else if (controlUnanswered() && !startedInTray) {
      window.setTimeout(showFullControlCard, 800);
    }
    // No run is going yet: a caption left from a run the app closed on goes.
    clearCaption();
    // Freeze and lag reports (numbers only), so a freeze is traced on the PC
    // it happens on.
    startPerfReports(() => active?.model ?? null);
    bootMark("js: init done");
    await recoverFromWatchdog();
  } catch (error) {
    // A failure here must still leave a usable window on screen.
    workspace.appendConsole("stderr", `Startup problem: ${String(error)}`);
  } finally {
    revealWindow();
  }
}

/** A diagram picture (PNG data URL) stored as a file the app can copy or save. */
async function diagramFile(pngDataUrl: string) {
  const base64 = pngDataUrl.slice(pngDataUrl.indexOf(",") + 1);
  return api.saveAttachment("diagram.png", base64);
}

/** A Markdown code fence, kept out of template text where backticks end it. */
const FENCE = "`".repeat(3);

configureDiagramActions({
  copyImage: async (png) => {
    const file = await diagramFile(png);
    await api.copyImage(file.path);
  },
  saveImage: async (png) => {
    const file = await diagramFile(png);
    await api.saveImageAs(file.path, "diagram.png");
  },
  fix: (_code, error) => {
    if (!active) return;
    void submitPrompt(
      active,
      `The diagram in your last answer could not be drawn (${error.split("\n")[0]}). Please send it again as a corrected Mermaid diagram.`
    );
  },
  // "Change…" under a diagram: the request goes to the chat with the
  // diagram's text, and the AI answers with the updated picture.
  edit: (code, request) => {
    if (!active) return;
    void submitPrompt(
      active,
      `Please change this diagram: ${request}\n\nThe diagram now:\n${FENCE}mermaid\n${code}\n${FENCE}\n\nSend the updated diagram, keeping any %% plan line and the ids of boxes that stay, with one sentence saying what changed.`
    );
  },
  // The quality guard: a busy diagram is redrawn simpler by the chat's own
  // model, then swapped into the saved reply (skipped in Bridge mode).
  simplify: (code) =>
    active?.side === "bridge"
      ? Promise.resolve(null)
      : api.simplifyDiagram(code, active?.provider, active?.model).catch(() => null),
  replaced: (_node, original, simpler) => {
    // The placeholder may have been repainted away meanwhile, so the chat
    // that holds this text is found by the text itself.
    for (const controller of controllers.values()) {
      if (controller.chat.replaceDiagramCode(original, simpler)) {
        if (!controller.running) schedulePersist(controller);
        return;
      }
    }
  }
});

const runGuard = createRunGuard({
  runs: () => controllers.values(),
  isActive: (id) => api.runActive(id),
  stop: (id) => api.stopAgent(id),
  settle: (id) => {
    void emit("agent-event", { kind: "cancelled", session_id: id, iteration: 0 });
  }
});
runGuard.start();

/** When Stop was pressed in each chat, until its run settles. */
const stopPressedAt = new Map<string, number>();

/** A Stop that still has not settled after this long is reported once. */
const STOP_STUCK_MS = 15_000;

function noteStopPressed(id: string) {
  if (stopPressedAt.has(id)) return;
  const at = performance.now();
  stopPressedAt.set(id, at);
  window.setTimeout(() => {
    if (stopPressedAt.get(id) === at) reportSlowStop(performance.now() - at, "still stopping");
  }, STOP_STUCK_MS);
}

/** A run ended: report the Stop that led to it when it took too long. */
function noteRunSettled(id: string, how: string) {
  const at = stopPressedAt.get(id);
  if (at === undefined) return;
  stopPressedAt.delete(id);
  const took = performance.now() - at;
  if (took > SLOW_STOP_MS && took < STOP_STUCK_MS) reportSlowStop(took, how);
}

/** The welcome's errand, kept across the restart full potential can bring. */
const PENDING_TRY_KEY = "horma-cu-pending-try";

function takePendingTry(): string | null {
  try {
    const text = window.localStorage.getItem(PENDING_TRY_KEY);
    window.localStorage.removeItem(PENDING_TRY_KEY);
    return text;
  } catch {
    return null;
  }
}

function setPendingTry(text: string | null) {
  try {
    if (text) window.localStorage.setItem(PENDING_TRY_KEY, text);
    else window.localStorage.removeItem(PENDING_TRY_KEY);
  } catch {
    /* no storage: a restart just will not resend it */
  }
}

/**
 * The welcome's "Try computer use": full potential first (opening Chrome is
 * outside the app), then the errand. Windows may restart the app to grant
 * it; the errand is saved first so the fresh copy sends it. Resolves with
 * what to tell the user when it could not start.
 */
async function tryComputerUse(): Promise<{ note: string; fallbackLabel: string } | null> {
  if (!(settings?.fullControl ?? false)) {
    setPendingTry(TRY_COMPUTER_USE_PROMPT);
    const result = await api.enableFullControl();
    if (result.status === "restarting") return null;
    setPendingTry(null);
    // Any answer is an answer: the full-potential card is not asked again.
    if (settings) settings.controlPrompted = true;
    void api.controlPromptSeen().catch(() => {});
    if (result.status !== "on") {
      return {
        note:
          result.status === "declined"
            ? "Windows did not give permission, so computer use stays inside the app's preview window. You can turn it on later in Settings."
            : result.message ?? `${CONTROL_ASKER} could not finish that.`,
        fallbackLabel: "Try it in the preview window"
      };
    }
    if (settings) settings.fullControl = true;
  }
  const target = await codeChat();
  if (target) void submitPrompt(target, TRY_COMPUTER_USE_PROMPT);
  return null;
}

/**
 * What the chat says once full power is on. It carries the request itself:
 * after a restart the agent starts from this message, and a continuation that
 * only said "go ahead" left it hunting for what was asked.
 */
function fullPowerContinuation(controller: ChatController | null): string {
  const lead = "Full power is on now. Please go ahead with my request, outside the software.";
  if (!controller) return lead;
  const asked = controller.chat
    .messagesSnapshot()
    .filter((message) => message.role === "user" && (message.text ?? "").trim())
    .map((message) => (message.text ?? "").trim())
    .filter((text) => !text.startsWith("Full power is on now."))
    .pop();
  if (!asked) return lead;
  const request = asked.length > 4000 ? `${asked.slice(0, 4000)}...` : asked;
  return `${lead}\n\nMy request: ${request}`;
}

/** The chat and message to continue once a full-power restart is done. */
const FULL_POWER_RESUME_KEY = "horma-full-power-resume";

function takeFullPowerResume(): { chatId: string; text: string } | null {
  try {
    const raw = window.localStorage.getItem(FULL_POWER_RESUME_KEY);
    window.localStorage.removeItem(FULL_POWER_RESUME_KEY);
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value.chatId === "string" && typeof value.text === "string" ? value : null;
  } catch {
    return null;
  }
}

function setFullPowerResume(value: { chatId: string; text: string } | null) {
  try {
    if (value) window.localStorage.setItem(FULL_POWER_RESUME_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(FULL_POWER_RESUME_KEY);
  } catch {
    /* no storage: a restart just will not continue it */
  }
}

let fullPowerCardOpen = false;

/**
 * The agent asked for full power (`request_full_power`). The popup explains
 * and turns it on; the request then continues by itself - right away when
 * Windows grants it in place, or after the restart it can bring, through the
 * same saved errand the welcome's "Try computer use" uses.
 */
function offerFullPower(sessionId: string, args: unknown): void {
  if (!HAS_DESKTOP_CONTROL || fullPowerCardOpen) return;
  let reason = "";
  try {
    const parsed = typeof args === "string" ? JSON.parse(args) : args;
    const value = (parsed as { reason?: unknown } | null)?.reason;
    if (typeof value === "string") reason = value;
  } catch {
    /* half-streamed arguments: the popup simply shows no reason */
  }
  const controller = controllers.get(sessionId) ?? null;
  fullPowerCardOpen = true;
  showFullPowerCard({
    reason,
    // Docked above the chatbox of the chat that asked, like its questions.
    anchor: controller?.chat.composerBox ?? previewPanel.askAnchor(sessionId),
    onActivate: async () => {
      // Saved first: Windows may restart the app to grant it, and the fresh
      // copy reopens this chat and sends it once. Only a main chat continues.
      const continuation = fullPowerContinuation(controller);
      if (controller) setFullPowerResume({ chatId: controller.id, text: continuation });
      const result = await api.enableFullControl();
      if (result.status !== "restarting") setFullPowerResume(null);
      if (result.status === "on" || result.status === "restarting") {
        if (settings) {
          settings.controlPrompted = true;
          settings.fullControl = true;
        }
        void api.controlPromptSeen().catch(() => {});
      }
      if (result.status === "on" && controller) continueWithFullPower(controller, continuation);
      return result;
    },
    onClose: () => {
      fullPowerCardOpen = false;
    }
  });
}

/**
 * A step in the user's own Chrome waits for the HORMACHUELOS extension
 * (chrome.rs `link_or_wait`): the "Add HORMACHUELOS to Chrome" popup, one for
 * every chat waiting, closed once none is. The steps go on by themselves when
 * the extension connects.
 */
const chromeWaiting = new Set<string>();
let chromeCard: ChromeCard | null = null;
listen<{ session_id: string; waiting: boolean; added?: boolean; connected?: boolean }>("chrome-needed", (event) => {
  const { session_id, waiting, added, connected } = event.payload;
  if (waiting) {
    chromeWaiting.add(session_id);
    chromeCard ??= showChromeCard({
      added: Boolean(added),
      onOpen: () => api.chromeOpen(!added),
      onSkip: () => {
        chromeCard = null;
        chromeWaiting.clear();
        void api.chromeSkip().catch(() => {});
      },
    });
    return;
  }
  chromeWaiting.delete(session_id);
  if (chromeWaiting.size === 0 && chromeCard) {
    chromeCard.finish(Boolean(connected));
    chromeCard = null;
  }
});

// Open Voice & mic settings when requested from the microphone button menu.
window.addEventListener("horma-open-voice-settings", () => {
  settingsPanel.open("voice");
});

// Keep the global hold-to-talk hotkey synchronized with user preferences and
// route hotkey events into HORMACHUELOS when in front, or any focused desktop app.
const externalDictation = createDictation();
let hotkeyTarget: "chat" | "external" | null = null;
/** When the last outside take ended: words that come much later are not typed. */
let externalStoppedAt = 0;
const EXTERNAL_TYPE_WITHIN_MS = 15_000;
// Only a real change of shortcut reaches the key watcher (it resets a held key).
let sentHotkeyMode = -1;
const syncHotkeyMode = () => {
  const mode = hotkeyModeCode(getDictationSettings().globalHotkey);
  if (mode === sentHotkeyMode) return;
  sentHotkeyMode = mode;
  if (hotkeyTarget !== null) {
    // The shortcut changed mid-take: settle it, since its key-up will not come.
    if (hotkeyTarget === "chat") active?.chat.stopHotkeyDictation();
    else externalDictation.stop();
    hotkeyTarget = null;
  }
  void api.dictationSetHotkey(mode).catch(() => {});
};
syncHotkeyMode();
onDictationSettingsChange(() => syncHotkeyMode());

void listen<{ action: "start" | "stop" | "cancel"; external: boolean }>("dictation://hotkey", ({ payload }) => {
  if (payload.action === "start") {
    if (hotkeyTarget !== null) return;
    if (!payload.external && active) {
      hotkeyTarget = "chat";
      active.chat.startHotkeyDictation();
    } else {
      hotkeyTarget = "external";
      externalStoppedAt = 0;
      externalDictation.start(
        (text, final) => {
          if (!final || !text) return;
          // Too late to know which window it was meant for: copy, never type.
          if (externalStoppedAt && Date.now() - externalStoppedAt > EXTERNAL_TYPE_WITHIN_MS) {
            void navigator.clipboard.writeText(text).then(
              () => showToast("Your words took a while, so they were copied instead - paste them with Ctrl+V"),
              () => showToast(text)
            );
            return;
          }
          void api.dictationTypeText(`${text} `).catch((error) => showToast(String(error), true));
        },
        { hold: true, external: true }
      );
    }
    return;
  }

  const current = hotkeyTarget;
  hotkeyTarget = null;
  if (payload.action === "stop") {
    if (current === "chat") active?.chat.stopHotkeyDictation();
    else if (current === "external") {
      externalStoppedAt = Date.now();
      externalDictation.stop();
    }
    return;
  }

  if (payload.action === "cancel") {
    if (current === "chat") active?.chat.cancelHotkeyDictation();
    else if (current === "external") externalDictation.cancel();
  }
});

/** Full power came on without a restart: the chat continues its request. */
function continueWithFullPower(controller: ChatController, text: string): void {
  if (controller.running) {
    // The agent is still finishing its "this needs full power" reply: the
    // continuation waits its turn like anything typed meanwhile.
    controller.queue.push({ id: crypto.randomUUID(), text, attachments: [] });
    return;
  }
  void submitPrompt(controller, text);
}

let pageClockLast = performance.now();
let pageClockWorst = 0;
// Each tick is also written down, and a watchdog reload keeps sessionStorage:
// the fresh page's freeze report then says whether the page that went quiet
// was still running (its beats were lost on the way) or itself stuck.
const PAGE_TICK_KEY = "hormachuelos.page-tick";
let previousPageTick = 0;
try {
  previousPageTick = Number(sessionStorage.getItem(PAGE_TICK_KEY) ?? 0) || 0;
} catch {
  /* no storage: the report goes without it */
}
window.setInterval(() => {
  const now = performance.now();
  pageClockWorst = Math.max(pageClockWorst, now - pageClockLast);
  pageClockLast = now;
  try {
    sessionStorage.setItem(PAGE_TICK_KEY, String(Date.now()));
  } catch {
    /* as above */
  }
}, 250);
// The first beat goes at once: the watchdog gives a reloaded page eight
// seconds to beat before it ends the renderer, and a slow start used to spend
// two of them waiting for the timer.
const beatNow = () => {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const stats = {
    heapMb: memory ? Math.round(memory.usedJSHeapSize / 1048576) : 0,
    nodes: document.getElementsByTagName("*").length,
    segments: document.querySelectorAll(".assistant-body > *").length,
    running: Boolean(active?.running),
    worstGapMs: Math.round(pageClockWorst)
  };
  pageClockWorst = 0;
  void api.uiBeat(active?.id ?? null, project, stats).catch(() => {});
};
beatNow();
window.setInterval(beatNow, 2_000);

/**
 * The newest freeze recoveries on this PC, as a short note for Send feedback:
 * what the page looked like just before it went quiet. Empty when there were
 * none, or when they are old news (older than two days).
 */
async function recoveryNote(): Promise<string> {
  try {
    const records = (await api.uiRecoveryLog(3)).filter(
      (record) => Date.now() - Number(record["at"] ?? 0) < 2 * 24 * 60 * 60 * 1000
    );
    if (records.length === 0) return "";
    const rows = records.map((record) => {
      const beat = (record["lastBeat"] ?? {}) as Record<string, unknown>;
      // The watchdog logs four kinds (watchdog.rs). Each row says which, with
      // only the fields its record has: a late window thread read as a page
      // freeze printed "silent undefineds" and a "main BLOCKED" that never was.
      const kind =
        record["silentS"] != null
          ? [
              `silent ${record["silentS"]}s`,
              `main ${record["mainThreadAnswered"] ? "ok" : "BLOCKED"}`,
              `run ${record["runStillGoing"] ? "going" : "none"}`
            ]
          : record["hostStallMs"] != null
            ? [`main slow ${record["hostStallMs"]}ms`]
            : record["neverBeatS"] != null
              ? [`page never started ${record["neverBeatS"]}s`]
              : record["webContentCrashes"] != null
                ? [`page crashed (${record["webContentCrashes"]} so far)`]
                : [];
      const fields: [string, unknown, string][] = [
        ["heap", beat["heapMb"], "MB"],
        ["nodes", beat["nodes"], ""],
        ["segs", beat["segments"], ""],
        ["gap", beat["worstGapMs"], "ms"],
        ["chat", record["chatKb"], "KB"]
      ];
      return [
        new Date(Number(record["at"])).toISOString().slice(5, 16).replace("T", " "),
        `v${record["version"]}`,
        ...kind,
        ...fields.filter(([, value]) => value != null).map(([name, value, unit]) => `${name} ${value}${unit}`)
      ].join(" · ");
    });
    return "\n\n[freeze reports]\n" + rows.join("\n");
  } catch {
    return "";
  }
}

/**
 * After the watchdog reloaded a stuck window: reopen the chat that was on
 * screen and say plainly what happened. The run was stopped before the reload;
 * the chat saved its work as it went, so nothing done so far is lost.
 */
async function recoverFromWatchdog() {
  let recovered: Awaited<ReturnType<typeof api.uiRecovered>> = null;
  try {
    recovered = await api.uiRecovered();
  } catch {
    return;
  }
  if (!recovered) return;
  // The watchdog had to reload this window: report what it saw.
  void api
    .uiRecoveryLog(1)
    .then((records) => reportFreeze(records[records.length - 1], previousPageTick))
    .catch(() => reportFreeze(undefined, previousPageTick));
  if (recovered.chat) {
    try {
      // The side is saved with the window: Chat and Bridge chats reopen from
      // their own lists, never looked for in a project.
      if (side === "chat") await loadThread(recovered.chat, "chat");
      else if (side === "bridge") await loadThread(recovered.chat, "bridge");
      else await openProjectThread(recovered.project ?? null, recovered.chat);
    } catch {
      /* the chat may never have been saved; the note still goes on screen */
    }
  }
  const controller = recovered.chat ? controllers.get(recovered.chat) : undefined;
  if (recovered.running && controller) {
    // The run was never stopped: it kept working while the window reloaded.
    // Pick it back up, so its next steps stream in below and it ends normally.
    controller.chat.addNotice({
      title: "Recovered",
      lines: [
        "The app window stopped responding for a moment, so it was reloaded.",
        "The AI kept working the whole time - its next steps appear below. No need to type \"continue\"."
      ]
    });
    controller.running = true;
    controller.chat.setRunning(true);
    controller.chat.addAssistant();
    syncSidebar();
    const watch = window.setInterval(() => {
      if (!controller.running) {
        window.clearInterval(watch);
        return;
      }
      void api.runActive(controller.id).then((alive) => {
        if (alive || !controller.running) return;
        window.clearInterval(watch);
        controller.running = false;
        controller.chat.setRunning(false);
        syncSidebar();
        void persistThread(controller);
      }).catch(() => {});
    }, 5_000);
    return;
  }
  // The whole app hung and restarted itself, which ended any run that was going.
  const lines = recovered.restarted
    ? [
        "The app stopped responding for a minute, so it restarted itself.",
        "Your chat is saved up to when it stopped responding. If the AI was working, send a message (for example \"continue\") to carry on."
      ]
    : [
        "The app window stopped responding, so it was reloaded.",
        "Your chat and the AI's work so far are saved. Send a message (for example \"continue\") to carry on."
      ];
  if (active) active.chat.addNotice({ title: "Recovered", lines });
  else showToast(lines.join(" "));
}

// Show the window even if init never settles, so the app can never look dead.
window.setTimeout(() => {
  if (!startedInTray) revealWindow();
}, 5000);
// Every top-level line ran: the startup guard stands down (and takes back a
// "couldn't start" it put up on a start that was only slow).
bootGuard.__hormaReady = true;
document.getElementById("boot-error")?.remove();
void init();
