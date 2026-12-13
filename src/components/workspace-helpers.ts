import type { WorkspaceNode } from "../ipc";

export interface ConsoleEntry {
  stream: string;
  line: string;
}

export type ConsoleFilter = "all" | "stderr";

export interface PreviewTabCandidate {
  id: string;
  scene?: string;
  pagePath: string;
  native: boolean;
  historyLength: number;
  url: string;
  urlInput: string;
}

export interface LauncherShortcutState {
  opened: boolean;
  launcherHidden: boolean;
  addMenuOpen: boolean;
  obscured: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  inEditable: boolean;
  inTerminal: boolean;
}

/** Filter a workspace file tree by case-insensitive name or relative path substring. */
export function filterWorkspaceTree(node: WorkspaceNode, query: string): WorkspaceNode | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return node;
  const matches =
    node.name.toLowerCase().includes(needle) || node.path.toLowerCase().includes(needle);
  if (node.kind === "file") return matches ? node : null;
  if (node.path !== "" && matches) return node;
  const children: WorkspaceNode[] = [];
  for (const child of node.children ?? []) {
    const filtered = filterWorkspaceTree(child, needle);
    if (filtered) children.push(filtered);
  }
  if (children.length === 0) return null;
  return { ...node, children };
}

/** Return console entries matching the active filter. */
export function filterConsoleEntries(
  entries: readonly ConsoleEntry[],
  filter: ConsoleFilter
): ConsoleEntry[] {
  if (filter === "stderr") {
    return entries.filter((entry) => entry.stream.toLowerCase() === "stderr");
  }
  return entries.slice();
}

/** Format console entries for clipboard copy. */
export function formatConsoleText(entries: readonly ConsoleEntry[]): string {
  return entries.map((entry) => `[${entry.stream}] ${entry.line}`).join("\n");
}

/**
 * Pick which browser tab "Preview project" should reuse: an existing non-scene
 * project preview tab first, then a completely blank tab, else null so a fresh
 * tab is created without hijacking an open website.
 */
export function pickProjectPreviewTab(
  tabs: readonly PreviewTabCandidate[],
  origin: string,
  isServedHere: (url: string, origin: string) => boolean
): string | null {
  for (let i = tabs.length - 1; i >= 0; i--) {
    const tab = tabs[i];
    if (tab.scene) continue;
    const isProject =
      Boolean(tab.pagePath) || (Boolean(origin) && Boolean(tab.url) && isServedHere(tab.url, origin));
    if (isProject) return tab.id;
  }
  for (let i = tabs.length - 1; i >= 0; i--) {
    const tab = tabs[i];
    if (tab.scene) continue;
    const isBlank =
      !tab.native &&
      !tab.pagePath &&
      tab.historyLength === 0 &&
      !tab.url.trim() &&
      !tab.urlInput.trim();
    if (isBlank) return tab.id;
  }
  return null;
}

/** Whether a single-letter launcher shortcut may fire for the current UI and keyboard state. */
export function canRunLauncherShortcut(state: LauncherShortcutState): boolean {
  return (
    state.opened &&
    !state.launcherHidden &&
    !state.addMenuOpen &&
    !state.obscured &&
    !state.altKey &&
    !state.ctrlKey &&
    !state.metaKey &&
    !state.shiftKey &&
    !state.repeat &&
    !state.isComposing &&
    !state.inEditable &&
    !state.inTerminal
  );
}

export interface SideChatHistoryMessage {
  role: string;
  text?: string;
}

/** Build the wire history for a side-chat turn from messages already in the transcript before the new send. */
export function buildSideChatHistory(
  context: readonly any[] | undefined,
  priorMessages: readonly SideChatHistoryMessage[]
): any[] {
  return [
    ...(context ?? []),
    ...priorMessages
      .filter(
        (message) =>
          message.role === "user" ||
          (message.role === "assistant" && (message.text ?? "").trim() !== "")
      )
      .map((message) => ({
        role: message.role,
        content: message.text || "(empty message)",
        tool_call_id: null,
        tool_name: null,
        tool_calls: null
      }))
  ];
}

export interface PanelVisibilityState {
  /** Whether the user wants the right panel open on the Code side (true by default). */
  userWantsOpen: boolean;
  /** True while the Chat side hides the Code-only panel without changing user preference. */
  sideHidden: boolean;
}

export type PanelVisibilityAction = "open" | "close" | "hide_for_side" | "show_for_side";

/** Default visibility state for the right panel: open on the Code side until closed. */
export function defaultPanelVisibility(): PanelVisibilityState {
  return { userWantsOpen: true, sideHidden: false };
}

/** Transition right-panel visibility across user actions and Chat/Code side switches. */
export function reducePanelVisibility(
  state: PanelVisibilityState,
  action: PanelVisibilityAction
): PanelVisibilityState {
  switch (action) {
    case "open":
      return { ...state, userWantsOpen: true };
    case "close":
      return { ...state, userWantsOpen: false };
    case "hide_for_side":
      return { ...state, sideHidden: true };
    case "show_for_side":
      return { ...state, sideHidden: false };
  }
}

/** Whether the right panel should currently be shown on screen. */
export function isPreviewPanelAllowedOpen(state: PanelVisibilityState): boolean {
  return !state.sideHidden && state.userWantsOpen;
}
