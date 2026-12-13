import { api, type WorkspaceNode } from "../ipc";
import { paintStepBody, type ToolSegment } from "./chat";
import { changeWords, splitPath, tally, type FileChange, type FileStatus } from "./files-changed";
import { icon } from "./icons";
import type { PiPanel } from "./pi";
import { showToast } from "./toast";
import {
  filterConsoleEntries,
  filterWorkspaceTree,
  formatConsoleText,
  type ConsoleEntry,
  type ConsoleFilter
} from "./workspace-helpers";

export type InspectorTab = "files" | "changes" | "console" | "preview" | "pi";

const CHANGE_LABEL: Record<FileStatus, string> = {
  new: "New",
  edited: "Edited",
  deleted: "Deleted",
  moved: "Moved"
};

function makeChevron(): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = "fc-chev";
  el.appendChild(icon("chevron", 13));
  return el;
}

export class Workspace {
  node: HTMLElement;
  onTabChange: ((tab: InspectorTab) => void) | null = null;
  onPreviewFile: ((path: string) => void) | null = null;

  private tab: InspectorTab = "files";
  private filesPane: HTMLElement;
  private treeBody: HTMLElement;
  private fileFilterInput: HTMLInputElement;
  private fileFilterClear: HTMLButtonElement;
  private changesPane: HTMLElement;
  private changesHead: HTMLElement;
  private changesBody: HTMLElement;
  private consolePane: HTMLElement;
  private consoleAllBtn: HTMLButtonElement;
  private consoleErrBtn: HTMLButtonElement;
  private consoleCopyBtn: HTMLButtonElement;
  private consoleClearBtn: HTMLButtonElement;
  private consoleLog: HTMLElement;
  private consoleBox: HTMLElement;
  private previewPane: HTMLElement;
  private piPane: HTMLElement;
  private piPanel: PiPanel;
  private previewFrame: HTMLIFrameElement;
  private tabBar: HTMLElement;
  private content: HTMLElement;

  private tabButtons = new Map<InspectorTab, HTMLButtonElement>();
  private tabBadges = new Map<InspectorTab, HTMLElement>();

  private filesSeq = 0;
  private filesRefreshTimer = 0;
  private cachedTree: WorkspaceNode | null = null;
  private fileQuery = "";
  private fileViewerEl: HTMLElement | null = null;
  private fileViewerPath: string | null = null;

  private consoleEntries: ConsoleEntry[] = [];
  private consoleFilter: ConsoleFilter = "all";
  private consoleFrame = 0;
  private consoleScrollQueued = false;
  private toolActivity: string[] = [];
  private openDiffPaths = new Set<string>();
  private seenDiffPaths = new Set<string>();

  private changesSource: (() => { project: string | null; changes: FileChange<ToolSegment>[] }) | null = null;
  private projectPath: () => string | null = () => null;
  private bridgeSide = false;

  setBridgeSide(on: boolean) {
    this.bridgeSide = on;
    for (const tab of ["console", "pi"] as const) {
      const btn = this.tabButtons.get(tab);
      if (btn) btn.hidden = on;
    }
    if (on && (this.tab === "console" || this.tab === "pi")) {
      this.setTab("files");
    }
  }

  constructor(piPanel: PiPanel) {
    this.node = document.createElement("aside");
    this.node.className = "workspace";
    this.piPanel = piPanel;

    this.tabBar = document.createElement("div");
    this.tabBar.className = "ws-tabs";
    this.content = document.createElement("div");
    this.content.className = "ws-content";

    // ── Files pane ──────────────────────────────────────────────────────────
    this.filesPane = document.createElement("div");
    this.filesPane.className = "ws-files-pane";
    const filesToolbar = document.createElement("div");
    filesToolbar.className = "ws-toolbar";
    const filterWrap = document.createElement("div");
    filterWrap.className = "ws-filter-wrap";
    this.fileFilterInput = document.createElement("input");
    this.fileFilterInput.type = "text";
    this.fileFilterInput.className = "ws-filter";
    this.fileFilterInput.placeholder = "Filter files...";
    this.fileFilterInput.setAttribute("aria-label", "Filter files");
    this.fileFilterInput.spellcheck = false;
    this.fileFilterClear = document.createElement("button");
    this.fileFilterClear.type = "button";
    this.fileFilterClear.className = "ws-filter-clear";
    this.fileFilterClear.title = "Clear filter";
    this.fileFilterClear.setAttribute("aria-label", "Clear filter");
    this.fileFilterClear.hidden = true;
    this.fileFilterClear.appendChild(icon("x", 12));
    this.fileFilterInput.addEventListener("input", () => {
      this.fileQuery = this.fileFilterInput.value;
      this.fileFilterClear.hidden = !this.fileQuery;
      this.renderFileTree();
    });
    this.fileFilterInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.fileQuery) {
        event.preventDefault();
        event.stopPropagation();
        this.fileQuery = "";
        this.fileFilterInput.value = "";
        this.fileFilterClear.hidden = true;
        this.renderFileTree();
      }
    });
    this.fileFilterClear.addEventListener("click", () => {
      this.fileQuery = "";
      this.fileFilterInput.value = "";
      this.fileFilterClear.hidden = true;
      this.renderFileTree();
      this.fileFilterInput.focus();
    });
    filterWrap.append(this.fileFilterInput, this.fileFilterClear);
    const refreshFilesBtn = document.createElement("button");
    refreshFilesBtn.type = "button";
    refreshFilesBtn.className = "ws-tool-btn";
    refreshFilesBtn.title = "Refresh files";
    refreshFilesBtn.setAttribute("aria-label", "Refresh files");
    refreshFilesBtn.appendChild(icon("refresh", 13));
    refreshFilesBtn.addEventListener("click", () => void this.refreshFiles());
    filesToolbar.append(filterWrap, refreshFilesBtn);
    this.treeBody = document.createElement("div");
    this.treeBody.className = "ws-tree-body";
    this.filesPane.append(filesToolbar, this.treeBody);

    // ── Changes pane ────────────────────────────────────────────────────────
    this.changesPane = document.createElement("div");
    this.changesPane.className = "ws-changes-pane";
    this.changesHead = document.createElement("div");
    this.changesHead.className = "ws-toolbar ws-changes-head";
    this.changesBody = document.createElement("div");
    this.changesBody.className = "ws-changes-body";
    this.changesPane.append(this.changesHead, this.changesBody);

    // ── Console pane ────────────────────────────────────────────────────────
    this.consolePane = document.createElement("div");
    this.consolePane.className = "ws-console-pane";
    const consoleHead = document.createElement("div");
    consoleHead.className = "ws-toolbar ws-console-head";
    const filterGroup = document.createElement("div");
    filterGroup.className = "ws-pill-group";
    this.consoleAllBtn = document.createElement("button");
    this.consoleAllBtn.type = "button";
    this.consoleAllBtn.className = "ws-pill-btn active";
    this.consoleAllBtn.textContent = "All";
    this.consoleAllBtn.addEventListener("click", () => {
      this.consoleFilter = "all";
      this.renderConsole(false);
    });
    this.consoleErrBtn = document.createElement("button");
    this.consoleErrBtn.type = "button";
    this.consoleErrBtn.className = "ws-pill-btn";
    this.consoleErrBtn.textContent = "Errors";
    this.consoleErrBtn.addEventListener("click", () => {
      this.consoleFilter = "stderr";
      this.renderConsole(false);
    });
    filterGroup.append(this.consoleAllBtn, this.consoleErrBtn);

    const consoleActions = document.createElement("div");
    consoleActions.className = "ws-toolbar-actions";
    this.consoleCopyBtn = document.createElement("button");
    this.consoleCopyBtn.type = "button";
    this.consoleCopyBtn.className = "ws-tool-btn";
    this.consoleCopyBtn.title = "Copy console output";
    this.consoleCopyBtn.setAttribute("aria-label", "Copy console output");
    this.consoleCopyBtn.appendChild(icon("copy", 13));
    this.consoleCopyBtn.addEventListener("click", () => {
      const visible = filterConsoleEntries(this.consoleEntries, this.consoleFilter);
      if (visible.length === 0) return;
      void navigator.clipboard
        ?.writeText(formatConsoleText(visible))
        .then(() => showToast("Copied console output"))
        .catch(() => {});
    });
    this.consoleClearBtn = document.createElement("button");
    this.consoleClearBtn.type = "button";
    this.consoleClearBtn.className = "ws-tool-btn";
    this.consoleClearBtn.title = "Clear console";
    this.consoleClearBtn.setAttribute("aria-label", "Clear console");
    this.consoleClearBtn.appendChild(icon("trash", 13));
    this.consoleClearBtn.addEventListener("click", () => this.clearConsole());
    consoleActions.append(this.consoleCopyBtn, this.consoleClearBtn);
    consoleHead.append(filterGroup, consoleActions);

    this.consoleLog = document.createElement("div");
    this.consoleLog.className = "console-log";
    this.consoleBox = document.createElement("div");
    this.consoleBox.className = "console-box";
    this.consoleBox.setAttribute("role", "log");
    this.consoleBox.setAttribute("aria-live", "polite");
    this.consoleLog.appendChild(this.consoleBox);
    this.consolePane.append(consoleHead, this.consoleLog);

    // ── Legacy preview fallback & Packages pane ─────────────────────────────
    this.previewPane = document.createElement("div");
    this.previewPane.className = "preview-pane";
    this.previewFrame = document.createElement("iframe");
    this.previewFrame.setAttribute("sandbox", "allow-scripts");
    this.previewPane.appendChild(this.previewFrame);

    this.piPane = piPanel.node;

    this.content.append(
      this.filesPane,
      this.changesPane,
      this.consolePane,
      this.previewPane,
      this.piPane
    );
    this.node.append(this.tabBar, this.content);

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.fileViewerEl) return;
      if (!this.node.classList.contains("open") || this.tab !== "files") return;
      if (
        document.querySelector(
          ".modal-overlay:not(.hidden), .image-lightbox, .device-menu, .update-gate, .brain-view:not([hidden]), .pw-add-menu:not(.hidden), .appearance-pop, [role='dialog'], [aria-modal='true']"
        )
      ) {
        return;
      }
      event.preventDefault();
      this.closeFileViewer();
    });

    this.renderTabs();
    this.renderConsole(false);
    this.setTab("files");
  }

  /** Supply the active chat's folded file changes (for the Changes tab). */
  setChangesSource(source: () => { project: string | null; changes: FileChange<ToolSegment>[] }) {
    this.changesSource = source;
    this.syncTabBadges();
  }

  /** Supply the current project root path (for Show in folder actions). */
  setProjectPath(getter: () => string | null) {
    this.projectPath = getter;
  }

  /** Return the current project root path, or null when no project is open. */
  getProjectPath(): string | null {
    return this.projectPath();
  }

  setTab(tab: InspectorTab) {
    if (tab === "preview" && this.onPreviewFile) {
      this.onPreviewFile("index.html");
      return;
    }
    if (tab !== "files") this.closeFileViewer();
    this.tab = tab;
    this.filesPane.hidden = tab !== "files";
    this.changesPane.hidden = tab !== "changes";
    this.consolePane.hidden = tab !== "console";
    this.previewPane.hidden = tab !== "preview";
    this.piPane.hidden = tab !== "pi";
    this.renderTabs();
    this.onTabChange?.(tab);
    if (tab === "files") void this.refreshFiles();
    if (tab === "changes") void this.refreshChanges();
    if (tab === "console") this.renderConsole(true);
    if (tab === "preview") void this.refreshPreview();
    if (tab === "pi") void this.piPanel.refresh();
  }

  /** Called when the Project tab is shown or brought to front in the panel. */
  onShow() {
    if (this.tab === "files") void this.refreshFiles();
    else if (this.tab === "changes") void this.refreshChanges();
    else if (this.tab === "console") this.renderConsole(true);
    else if (this.tab === "pi") void this.piPanel.refresh();
    else if (this.tab === "preview") void this.refreshPreview();
  }

  /** Reset project-scoped file state after opening, switching, or closing a project. */
  onProjectChanged() {
    if (this.filesRefreshTimer) {
      window.clearTimeout(this.filesRefreshTimer);
      this.filesRefreshTimer = 0;
    }
    this.closeFileViewer();
    this.cachedTree = null;
    this.fileQuery = "";
    this.fileFilterInput.value = "";
    this.fileFilterClear.hidden = true;
    this.openDiffPaths.clear();
    this.seenDiffPaths.clear();
    this.syncTabBadges();
    if (this.node.classList.contains("open")) {
      this.onShow();
    }
  }

  /** Reset diff expansion state and refresh Changes when switching chats. */
  onChatChanged() {
    this.openDiffPaths.clear();
    this.seenDiffPaths.clear();
    this.syncTabBadges();
    if (this.node.classList.contains("open") && this.tab === "changes") {
      void this.refreshChanges();
    }
  }

  /** Update Changes badge, invalidate stale tree cache, and live-refresh visible panes. */
  notifyChanges() {
    this.syncTabBadges();
    this.cachedTree = null;
    if (this.node.classList.contains("open") && this.tab === "changes") {
      void this.refreshChanges();
    } else if (this.node.classList.contains("open") && this.tab === "files") {
      if (this.filesRefreshTimer) window.clearTimeout(this.filesRefreshTimer);
      this.filesRefreshTimer = window.setTimeout(() => {
        this.filesRefreshTimer = 0;
        void this.refreshFiles();
      }, 300);
    }
  }

  /** The pane the panel is currently showing. */
  get currentTab(): InspectorTab {
    return this.tab;
  }

  private renderTabs() {
    if (this.tabButtons.size === 0) {
      const tabs: Array<[InspectorTab, string, string]> = [
        ["files", "Files", "folder"],
        ["changes", "Changes", "git"],
        ["console", "Console", "terminalBox"],
        ["pi", "Packages", "spark"]
      ];
      for (const [id, label, iconName] of tabs) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ws-tab";
        button.appendChild(icon(iconName, 13));
        const span = document.createElement("span");
        span.textContent = label;
        const badge = document.createElement("span");
        badge.className = "ws-tab-badge";
        badge.hidden = true;
        button.append(span, badge);
        button.addEventListener("click", () => this.setTab(id));
        this.tabBar.appendChild(button);
        this.tabButtons.set(id, button);
        this.tabBadges.set(id, badge);
      }
    }
    for (const [id, button] of this.tabButtons) {
      button.classList.toggle("active", this.tab === id);
      if (id === "console" || id === "pi") button.hidden = this.bridgeSide;
    }
    this.syncTabBadges();
  }

  private syncTabBadges(knownChanges?: FileChange<ToolSegment>[]) {
    const changesBadge = this.tabBadges.get("changes");
    if (changesBadge) {
      const count = knownChanges?.length ?? this.changesSource?.().changes.length ?? this.toolActivity.length;
      changesBadge.textContent = count > 99 ? "99+" : String(count);
      changesBadge.hidden = count === 0;
    }
    const consoleBadge = this.tabBadges.get("console");
    if (consoleBadge) {
      const errCount = this.consoleEntries.filter(
        (entry) => entry.stream.toLowerCase() === "stderr"
      ).length;
      const total = this.consoleEntries.length;
      if (errCount > 0) {
        consoleBadge.textContent = errCount > 99 ? "99+" : String(errCount);
        consoleBadge.classList.add("error");
        consoleBadge.title = `${errCount} ${errCount === 1 ? "error" : "errors"}`;
        consoleBadge.hidden = false;
      } else if (total > 0) {
        consoleBadge.textContent = total > 99 ? "99+" : String(total);
        consoleBadge.classList.remove("error");
        consoleBadge.title = `${total} console ${total === 1 ? "line" : "lines"}`;
        consoleBadge.hidden = false;
      } else {
        consoleBadge.hidden = true;
        consoleBadge.classList.remove("error");
      }
    }
  }

  async refreshFiles() {
    // Walking the project to build a tree nobody can see is pure cost: with the
    // panel closed, the entire tree was still built and left in the DOM. It is
    // loaded on the first open instead.
    if (!this.node.classList.contains("open")) {
      return;
    }
    const seq = ++this.filesSeq;
    if (!this.cachedTree) {
      const loading = document.createElement("div");
      loading.className = "ws-note";
      loading.textContent = "Loading project files...";
      this.treeBody.replaceChildren(loading);
    }
    try {
      const tree = await api.workspaceTree(this.projectPath());
      if (seq !== this.filesSeq) return;
      this.cachedTree = tree;
      this.renderFileTree();
    } catch (error) {
      if (seq !== this.filesSeq) return;
      this.cachedTree = null;
      const note = document.createElement("div");
      note.className = "ws-note";
      note.textContent = String(error).includes("no project open")
        ? "Open a project to browse files."
        : String(error);
      this.treeBody.replaceChildren(note);
    }
  }

  private renderFileTree() {
    if (!this.cachedTree) return;
    const filtered = filterWorkspaceTree(this.cachedTree, this.fileQuery);
    if (!filtered) {
      const note = document.createElement("div");
      note.className = "empty-note";
      note.textContent = `No files match "${this.fileQuery.trim()}".`;
      this.treeBody.replaceChildren(note);
      return;
    }
    this.treeBody.replaceChildren(this.renderNode(filtered, 0, Boolean(this.fileQuery.trim())));
  }

  private renderNode(node: WorkspaceNode, depth: number, expandAll: boolean): HTMLElement {
    const row = document.createElement("div");
    row.className = "tree-row";
    row.style.paddingLeft = `${depth * 14}px`;
    if (node.kind === "dir") {
      const summary = document.createElement("details");
      summary.open = expandAll || depth < 2;
      const label = document.createElement("summary");
      label.appendChild(icon("folder", 13));
      const span = document.createElement("span");
      span.textContent = node.name;
      label.appendChild(span);
      summary.appendChild(label);
      for (const child of node.children ?? []) {
        summary.appendChild(this.renderNode(child, depth + 1, expandAll));
      }
      row.appendChild(summary);
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tree-file";
      button.title = node.path;
      button.classList.toggle("active", node.path === this.fileViewerPath);
      button.appendChild(icon("file", 13));
      const span = document.createElement("span");
      span.textContent = node.name;
      button.appendChild(span);
      button.addEventListener("click", () => void this.openFile(node.path));
      row.appendChild(button);
    }
    return row;
  }

  private syncActiveTreeFile() {
    for (const button of this.treeBody.querySelectorAll<HTMLButtonElement>(".tree-file")) {
      button.classList.toggle("active", button.title === this.fileViewerPath);
    }
  }

  /** Close the inline file viewer if one is open in the Files pane. */
  closeFileViewer() {
    if (!this.fileViewerEl) return;
    this.fileViewerEl.remove();
    this.fileViewerEl = null;
    this.fileViewerPath = null;
    this.syncActiveTreeFile();
  }

  async openFile(path: string) {
    this.closeFileViewer();

    const viewer = document.createElement("div");
    viewer.className = "file-viewer";
    this.fileViewerEl = viewer;
    this.fileViewerPath = path;
    this.syncActiveTreeFile();

    const title = document.createElement("div");
    title.className = "file-viewer-title";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "ws-tool-btn";
    backBtn.title = "Close file (Esc)";
    backBtn.setAttribute("aria-label", "Close file");
    backBtn.appendChild(icon("x", 14));
    backBtn.addEventListener("click", () => this.closeFileViewer());

    const pathLabel = document.createElement("span");
    pathLabel.className = "file-viewer-path";
    pathLabel.textContent = path;
    pathLabel.title = path;

    const actions = document.createElement("div");
    actions.className = "file-viewer-actions";

    if (/\.html?$/i.test(path) && this.onPreviewFile) {
      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "ws-tool-btn";
      previewBtn.title = "Preview in Browser";
      previewBtn.setAttribute("aria-label", "Preview in Browser");
      previewBtn.appendChild(icon("eye", 13));
      previewBtn.addEventListener("click", () => this.onPreviewFile?.(path));
      actions.appendChild(previewBtn);
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "ws-tool-btn";
    copyBtn.title = "Copy file contents";
    copyBtn.setAttribute("aria-label", "Copy file contents");
    copyBtn.disabled = true;
    copyBtn.appendChild(icon("copy", 13));

    const folderBtn = document.createElement("button");
    folderBtn.type = "button";
    folderBtn.className = "ws-tool-btn";
    folderBtn.title = "Show in folder";
    folderBtn.setAttribute("aria-label", "Show in folder");
    folderBtn.appendChild(icon("folder", 13));
    folderBtn.addEventListener("click", () => {
      void api
        .showPathInFolder(path, this.projectPath())
        .catch(() => showToast("That file isn't on this PC any more.", true));
    });

    actions.append(copyBtn, folderBtn);
    title.append(backBtn, pathLabel, actions);

    const body = document.createElement("div");
    body.className = "file-viewer-body";
    const loading = document.createElement("div");
    loading.className = "ws-note";
    loading.textContent = `Loading ${path}...`;
    body.appendChild(loading);

    viewer.append(title, body);
    this.filesPane.appendChild(viewer);

    try {
      const text = await api.readFilePreview(path, this.projectPath());
      if (this.fileViewerEl !== viewer) return;
      const pre = document.createElement("pre");
      pre.textContent = text;
      body.replaceChildren(pre);
      copyBtn.disabled = false;
      copyBtn.addEventListener("click", () => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => showToast("Copied file contents"))
          .catch(() => {});
      });
    } catch (error) {
      if (this.fileViewerEl !== viewer) return;
      const note = document.createElement("div");
      note.className = "ws-note file-viewer-error";
      note.textContent = `Cannot preview this file: ${String(error)}`;
      body.replaceChildren(note);
    }
  }

  async refreshChanges() {
    const source = this.changesSource?.() ?? { project: this.projectPath(), changes: [] };
    const { project, changes } = source;
    this.syncTabBadges(changes);

    // Header
    this.changesHead.replaceChildren();
    const summary = document.createElement("div");
    summary.className = "ws-changes-summary";
    if (changes.length > 0) {
      const title = document.createElement("span");
      title.className = "ws-changes-count";
      title.textContent = `${changes.length} ${changes.length === 1 ? "file" : "files"}`;
      summary.appendChild(title);
      const pills = document.createElement("div");
      pills.className = "ws-changes-tally";
      for (const [status, n] of tally(changes)) {
        const pill = document.createElement("span");
        pill.className = `fc-pill fc-${status}`;
        pill.textContent = `${n} ${status}`;
        pills.appendChild(pill);
      }
      summary.appendChild(pills);
    } else {
      const title = document.createElement("span");
      title.className = "ws-changes-count";
      title.textContent = "Chat changes";
      summary.appendChild(title);
    }
    this.changesHead.appendChild(summary);

    const expandable = changes.filter((change) => change.status !== "deleted");
    if (expandable.length > 0) {
      const toggleAll = document.createElement("button");
      toggleAll.type = "button";
      toggleAll.className = "ws-tool-text-btn";
      const updateToggleLabel = () => {
        const allOpen = expandable.every((change) => this.openDiffPaths.has(change.path));
        toggleAll.textContent = allOpen ? "Collapse all" : "Expand all";
      };
      this.changesHead.appendChild(toggleAll);

      // Auto-expand the first file when there is a single change the user has not seen yet.
      if (expandable.length === 1 && !this.seenDiffPaths.has(expandable[0].path)) {
        this.openDiffPaths.add(expandable[0].path);
      }
      for (const change of changes) this.seenDiffPaths.add(change.path);
      updateToggleLabel();

      const detailsEls: Array<{ path: string; el: HTMLDetailsElement; ensurePainted: () => void }> = [];
      toggleAll.addEventListener("click", () => {
        const openAll = !expandable.every((change) => this.openDiffPaths.has(change.path));
        for (const item of detailsEls) {
          if (openAll) {
            this.openDiffPaths.add(item.path);
            item.ensurePainted();
            item.el.open = true;
          } else {
            this.openDiffPaths.delete(item.path);
            item.el.open = false;
          }
        }
        updateToggleLabel();
      });

      this.changesBody.replaceChildren();
      const list = document.createElement("div");
      list.className = "ws-changes-list";
      for (const change of changes) {
        const built = this.buildChangeRow(change, project, (isOpen) => {
          if (isOpen) this.openDiffPaths.add(change.path);
          else this.openDiffPaths.delete(change.path);
          updateToggleLabel();
        });
        if (built.details) detailsEls.push(built.details);
        list.appendChild(built.el);
      }
      this.changesBody.appendChild(list);
      return;
    }

    this.changesBody.replaceChildren();
    if (changes.length > 0) {
      const list = document.createElement("div");
      list.className = "ws-changes-list";
      for (const change of changes) {
        list.appendChild(this.buildChangeRow(change, project).el);
      }
      this.changesBody.appendChild(list);
      return;
    }

    if (this.toolActivity.length > 0 && !this.changesSource) {
      const list = document.createElement("div");
      list.className = "changes-list";
      for (const activity of this.toolActivity) {
        const row = document.createElement("div");
        row.className = "change-row";
        row.textContent = activity;
        list.appendChild(row);
      }
      this.changesBody.appendChild(list);
      return;
    }

    const note = document.createElement("div");
    note.className = "empty-note";
    note.textContent =
      "No file changes in this chat yet. Edits and new files made by the AI will appear here with before-and-after diffs.";
    this.changesBody.appendChild(note);
  }

  private buildChangeRow(
    change: FileChange<ToolSegment>,
    project: string | null,
    onToggle?: (open: boolean) => void
  ): {
    el: HTMLElement;
    details?: { path: string; el: HTMLDetailsElement; ensurePainted: () => void };
  } {
    const deleted = change.status === "deleted";
    const row = document.createElement(deleted ? "div" : "details");
    row.className = `ws-change-file fc-file fc-${change.status}`;

    const head = document.createElement(deleted ? "div" : "summary");
    head.className = "ws-change-row";
    head.title = change.path;

    const chev = deleted ? document.createElement("span") : makeChevron();
    if (deleted) chev.className = "fc-chev";
    const fileIcon = document.createElement("span");
    fileIcon.className = "fc-icon";
    fileIcon.appendChild(icon("file", 14));

    const { name, folder } = splitPath(change.path, project);
    const meta = document.createElement("div");
    meta.className = "ws-change-meta";

    const top = document.createElement("div");
    top.className = "ws-change-top";
    const nameEl = document.createElement("span");
    nameEl.className = "fc-name";
    nameEl.textContent = name;
    const badge = document.createElement("span");
    badge.className = "fc-badge";
    badge.textContent = CHANGE_LABEL[change.status];
    top.append(nameEl, badge);
    meta.appendChild(top);

    const words = changeWords(change);
    if (folder || words.length > 0) {
      const sub = document.createElement("div");
      sub.className = "ws-change-sub";
      if (folder) {
        const folderEl = document.createElement("span");
        folderEl.className = "fc-folder";
        folderEl.textContent = folder;
        sub.appendChild(folderEl);
      }
      if (words.length > 0) {
        const wordsEl = document.createElement("span");
        wordsEl.className = "ws-change-words";
        words.forEach((word, index) => {
          if (index > 0) wordsEl.appendChild(document.createTextNode(" · "));
          const part = document.createElement("span");
          part.className = `fc-${word.tone}`;
          part.textContent = word.text;
          wordsEl.appendChild(part);
        });
        sub.appendChild(wordsEl);
      }
      meta.appendChild(sub);
    }

    head.append(chev, fileIcon, meta);
    if (!(row instanceof HTMLDetailsElement)) {
      row.appendChild(head);
      return { el: row };
    }

    const detail = document.createElement("div");
    detail.className = "ws-change-detail";
    row.append(head, detail);

    const ensurePainted = () => {
      if (detail.firstChild) return;
      for (const step of change.refs) {
        const view = document.createElement("div");
        view.className = "tool-body step-view";
        paintStepBody(view, step);
        detail.appendChild(view);
      }
      const actions = document.createElement("div");
      actions.className = "fc-actions";
      const viewBtn = document.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "fc-btn";
      viewBtn.textContent = "View file";
      viewBtn.addEventListener("click", () => {
        this.setTab("files");
        void this.openFile(change.path);
      });
      const showBtn = document.createElement("button");
      showBtn.type = "button";
      showBtn.className = "fc-btn";
      showBtn.textContent = "Show in folder";
      showBtn.addEventListener("click", () => {
        void api
          .showPathInFolder(change.path, project)
          .catch(() =>
            showToast("That file isn't on this PC any more (it may have moved or been deleted).", true)
          );
      });
      actions.append(viewBtn, showBtn);
      detail.appendChild(actions);
    };

    if (this.openDiffPaths.has(change.path)) {
      ensurePainted();
      row.open = true;
    }

    row.addEventListener("toggle", () => {
      if (row.open) ensurePainted();
      onToggle?.(row.open);
    });

    return { el: row, details: { path: change.path, el: row, ensurePainted } };
  }

  recordToolActivity(summary: string) {
    if (summary && /wrote|edited/i.test(summary)) {
      this.toolActivity.push(summary);
    }
    this.notifyChanges();
  }

  appendConsole(stream: string, line: string) {
    const visible = this.node.classList.contains("open") && this.tab === "console";
    const wasNearBottom = visible
      ? this.consoleLog.scrollHeight - this.consoleLog.scrollTop - this.consoleLog.clientHeight < 40
      : false;
    this.consoleEntries.push({ stream, line });
    if (this.consoleEntries.length > 500) this.consoleEntries.shift();
    this.syncTabBadges();
    if (!visible) return;
    this.consoleScrollQueued = this.consoleScrollQueued || wasNearBottom;
    if (this.consoleFrame) return;
    this.consoleFrame = window.requestAnimationFrame(() => {
      this.consoleFrame = 0;
      const scroll = this.consoleScrollQueued;
      this.consoleScrollQueued = false;
      this.renderConsole(scroll);
    });
  }

  clearConsole() {
    if (this.consoleFrame) {
      window.cancelAnimationFrame(this.consoleFrame);
      this.consoleFrame = 0;
    }
    this.consoleScrollQueued = false;
    this.consoleEntries = [];
    this.renderConsole(false);
  }

  private renderConsole(scrollToBottom: boolean) {
    const errCount = this.consoleEntries.filter(
      (entry) => entry.stream.toLowerCase() === "stderr"
    ).length;
    const total = this.consoleEntries.length;
    this.consoleAllBtn.textContent = total > 0 ? `All (${total})` : "All";
    this.consoleErrBtn.textContent = errCount > 0 ? `Errors (${errCount})` : "Errors";
    this.consoleAllBtn.classList.toggle("active", this.consoleFilter === "all");
    this.consoleErrBtn.classList.toggle("active", this.consoleFilter === "stderr");

    const visible = filterConsoleEntries(this.consoleEntries, this.consoleFilter);
    this.consoleCopyBtn.disabled = visible.length === 0;
    this.consoleClearBtn.disabled = total === 0;
    this.syncTabBadges();

    if (visible.length === 0) {
      const note = document.createElement("div");
      note.className = "empty-note";
      note.textContent =
        total === 0 ? "No console output yet." : "No errors logged.";
      this.consoleBox.replaceChildren(note);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const entry of visible) {
      const row = document.createElement("div");
      const streamKey = entry.stream.toLowerCase();
      row.className = `console-line stream-${streamKey === "stderr" ? "stderr" : "stdout"}`;
      const badge = document.createElement("span");
      badge.className = "console-stream";
      badge.textContent = entry.stream;
      const text = document.createElement("span");
      text.className = "console-text";
      text.textContent = entry.line;
      row.append(badge, text);
      fragment.appendChild(row);
    }
    this.consoleBox.replaceChildren(fragment);
    if (scrollToBottom) {
      this.consoleLog.scrollTop = this.consoleLog.scrollHeight;
    }
  }

  private async refreshPreview() {
    this.previewPane.innerHTML = "";
    try {
      const html = await api.readFilePreview("index.html");
      this.previewFrame = document.createElement("iframe");
      this.previewFrame.setAttribute("sandbox", "allow-scripts");
      this.previewFrame.srcdoc = html;
      this.previewPane.appendChild(this.previewFrame);
    } catch (error) {
      const note = document.createElement("div");
      note.className = "empty-note";
      note.textContent = String(error).includes("no project open")
        ? "Open a project to use the live preview."
        : `Preview needs a project index.html (${String(error)})`;
      this.previewPane.appendChild(note);
    }
  }
}
