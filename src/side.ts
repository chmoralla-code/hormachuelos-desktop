/**
 * The app's sides: Chat (no workspace, no modes, its own chats and its own
 * model menu), Code (workspaces, modes, everything as before) and Bridge (the
 * coding agents installed on this PC, run in a project folder). Kept free of
 * the DOM and of models.ts, so its test runs under plain node.
 */
export type Side = "chat" | "code" | "bridge";

const SIDE_KEY = "hm.side";

/** The side last used on this PC: Code until another side was picked. */
export function loadSide(storage: Storage | null): Side {
  try {
    const saved = storage?.getItem(SIDE_KEY);
    return saved === "chat" || saved === "bridge" ? saved : "code";
  } catch {
    return "code";
  }
}

export function saveSide(storage: Storage | null, side: Side): void {
  try {
    storage?.setItem(SIDE_KEY, side);
  } catch {
    /* blocked storage: the side holds for this run */
  }
}

const CHAT_EFFORT_KEY = "hm.chatEffort";

/** The Chat side's own effort when none was picked; mirrors agent.rs CHAT_EFFORT. */
export const DEFAULT_CHAT_EFFORT = "high";

/** The effort last picked in the Chat model menu; never the Code side's stored level. */
export function loadChatEffort(storage: Storage | null): string {
  try {
    return storage?.getItem(CHAT_EFFORT_KEY) || DEFAULT_CHAT_EFFORT;
  } catch {
    return DEFAULT_CHAT_EFFORT;
  }
}

export function saveChatEffort(storage: Storage | null, effort: string): void {
  try {
    storage?.setItem(CHAT_EFFORT_KEY, effort);
  } catch {
    /* blocked storage: the pick holds for this run */
  }
}

const MODEL_EFFORTS_KEY = "hm.modelEfforts";

/**
 * Each model's own effort, so a pick for one chat's model never moves another
 * chat's: "code:<provider>/<model>" for the Code side, "chat:<model>" for the
 * Chat side. A model with no entry starts at its side's stored level.
 */
export function effortKey(side: Side, provider: string, model: string): string {
  return side === "chat" ? `chat:${model}` : `code:${provider}/${model}`;
}

export function loadModelEfforts(storage: Storage | null): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(MODEL_EFFORTS_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    );
  } catch {
    return {};
  }
}

export function saveModelEfforts(storage: Storage | null, efforts: Record<string, string>): void {
  try {
    storage?.setItem(MODEL_EFFORTS_KEY, JSON.stringify(efforts));
  } catch {
    /* blocked storage: the picks hold for this run */
  }
}

/**
 * A Chat run's arguments: the chat profile, no project (scoped, so the open
 * workspace is never handed over), no custom mode and no swarm. The engine
 * forces the same; the frontend sends them empty too.
 */
export function chatRunArgs<T extends object>(
  base: T,
  readLocal: boolean,
  effort: string = DEFAULT_CHAT_EFFORT,
  group?: string
): T & {
  profile: "chat";
  project: null;
  scoped: true;
  swarm: false;
  customModeName: undefined;
  customModeInstructions: undefined;
  chatReadLocal: boolean;
  chatEffort: string;
  chatGroup: string | undefined;
} {
  return {
    ...base,
    profile: "chat",
    project: null,
    scoped: true,
    swarm: false,
    customModeName: undefined,
    customModeInstructions: undefined,
    chatReadLocal: readLocal,
    chatEffort: effort,
    // The chat's group, when it sits in one: the engine reads its
    // instructions and files from disk.
    chatGroup: group || undefined
  };
}

/** Synthetic scope used when syncing Chat-side threads to the paired phone remote. */
export const CHAT_REMOTE_SCOPE = "__chat__";

/** Whether a side's chats go to the Chrome panel: only Code-side chats do. */
export function publishes(side: Side): boolean {
  return side === "code";
}

/**
 * Scope prefix for Bridge chats on the phone, followed by the chat's folder.
 * They are view-only there unless the desk turns on "Bridge messages from my
 * phone"; then each message is one a person typed, one per tap (see
 * runRemoteBridgePrompt), so nothing unattended ever reaches a provider's CLI.
 */
export const BRIDGE_REMOTE_PREFIX = "__bridge__:";

/** Whether a chat syncs to the paired phone remote: every side does unless temporary/private. */
export function publishesToPhone(_side: Side, ephemeral = false): boolean {
  return !ephemeral;
}
