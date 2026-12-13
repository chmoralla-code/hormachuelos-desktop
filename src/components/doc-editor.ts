import { api } from "../ipc";
import { answerFileName } from "./chat-export";
import { drawDiagrams } from "./diagrams";
import {
  DOC_QUICK_ACTIONS,
  DocHistory,
  buildDocEditPrompt,
  deriveDocTitle,
  docStats,
  extractDocUpdate,
  findSelectionRange,
  spliceEdit,
  type DocState,
  type PendingDocEdit,
  type TextRange
} from "./doc-editor-logic";
import { icon } from "./icons";
import { fileNameFromPath } from "./image-viewer";
import { renderMarkdown } from "./markdown";
import { showRichMenu } from "./rich-menu";
import { showToast } from "./toast";

export type { DocState, PendingDocEdit };

const WIDTH_KEY = "hm.docWidth";
const MIN_WIDTH = 360;

export interface DocEditorCallbacks {
  /** Called whenever the document's title, content, or open state changes (for persistence). */
  onChange: (state: DocState) => void;
  /** Called when the user asks the AI to edit a highlighted passage or the whole document. */
  onAskAi: (prompt: string, pending: PendingDocEdit) => void;
  /** Called when the panel opens or closes so the Chat composer button stays in sync. */
  onOpenChange: (open: boolean) => void;
}

interface ActiveSelection {
  text: string;
  range: TextRange;
}

/**
 * Side-by-side Document Editor ("Canvas") for the Chat side.
 * Lets users read a formatted document beside Chat, highlight any passage to
 * ask the AI to rewrite just that part (Shorter, Formal, Simpler, Tagalog,
 * Fix grammar, or custom), edit directly, Undo/Redo, and export to Word or PDF.
 */
export class DocEditor {
  readonly grip: HTMLElement;
  readonly node: HTMLElement;

  private titleInput: HTMLInputElement;
  private previewTab: HTMLButtonElement;
  private editTab: HTMLButtonElement;
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  private copyBtn: HTMLButtonElement;
  private exportBtn: HTMLButtonElement;

  private banner: HTMLElement;
  private bannerText: HTMLElement;
  private bannerUndoBtn: HTMLButtonElement;
  private bannerTimer?: number;

  private body: HTMLElement;
  private previewEl: HTMLElement;
  private textarea: HTMLTextAreaElement;

  private selectionBar: HTMLElement;
  private selectionInput: HTMLInputElement;
  private selectionSendBtn: HTMLButtonElement;

  private wholeInput: HTMLInputElement;
  private wholeSendBtn: HTMLButtonElement;
  private statsEl: HTMLElement;

  private mode: "preview" | "edit" = "preview";
  private open = false;
  private visible = false;
  private busy = false;
  private title = "Untitled document";
  private titleManual = false;
  private content = "";
  private history = new DocHistory("");
  private editSnapshotTimer?: number;
  private activeSelection: ActiveSelection | null = null;
  private widthPx = 560;

  constructor(private readonly callbacks: DocEditorCallbacks) {
    this.widthPx = this.loadWidth();

    this.grip = document.createElement("div");
    this.grip.className = "doc-editor-grip";
    this.grip.title = "Drag to resize document panel";
    this.grip.hidden = true;
    this.installResize();

    this.node = document.createElement("aside");
    this.node.className = "doc-editor";
    this.node.setAttribute("aria-label", "Document editor");
    this.node.hidden = true;

    // ── Header ──────────────────────────────────────────────────────────────
    const head = document.createElement("div");
    head.className = "doc-editor-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "doc-editor-title-wrap";
    const docIcon = icon("file", 15);
    docIcon.classList.add("doc-editor-icon");
    this.titleInput = document.createElement("input");
    this.titleInput.type = "text";
    this.titleInput.className = "doc-editor-title";
    this.titleInput.value = this.title;
    this.titleInput.placeholder = "Untitled document";
    this.titleInput.setAttribute("aria-label", "Document title");
    this.titleInput.addEventListener("input", () => {
      this.title = this.titleInput.value.trim() || "Untitled document";
      this.titleManual = Boolean(this.titleInput.value.trim());
      this.emitChange();
    });
    titleWrap.append(docIcon, this.titleInput);

    const modeSwitch = document.createElement("div");
    modeSwitch.className = "doc-editor-tabs";
    modeSwitch.setAttribute("role", "tablist");
    this.previewTab = document.createElement("button");
    this.previewTab.type = "button";
    this.previewTab.className = "doc-editor-tab active";
    this.previewTab.textContent = "Preview";
    this.previewTab.setAttribute("role", "tab");
    this.previewTab.setAttribute("aria-selected", "true");
    this.previewTab.addEventListener("click", () => this.setMode("preview"));

    this.editTab = document.createElement("button");
    this.editTab.type = "button";
    this.editTab.className = "doc-editor-tab";
    this.editTab.textContent = "Edit";
    this.editTab.setAttribute("role", "tab");
    this.editTab.setAttribute("aria-selected", "false");
    this.editTab.addEventListener("click", () => this.setMode("edit"));
    modeSwitch.append(this.previewTab, this.editTab);

    const actions = document.createElement("div");
    actions.className = "doc-editor-actions";

    this.undoBtn = this.iconBtn("rewind", "Undo", () => this.undo());
    this.redoBtn = this.iconBtn("forward", "Redo", () => this.redo());
    this.copyBtn = this.iconBtn("copy", "Copy document", () => void this.copyAll());

    this.exportBtn = document.createElement("button");
    this.exportBtn.type = "button";
    this.exportBtn.className = "doc-editor-export-btn";
    this.exportBtn.title = "Export as Word, PowerPoint, Excel, or PDF";
    const exportLabel = document.createElement("span");
    exportLabel.textContent = "Export";
    this.exportBtn.append(icon("save", 14), exportLabel, icon("down", 12));
    this.exportBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!this.content.trim()) return;
      const rect = this.exportBtn.getBoundingClientRect();
      showRichMenu(
        rect.left,
        rect.bottom + 6,
        [
          {
            label: "Word document (.docx)",
            icon: "file",
            run: () => void this.exportOffice("docx", "Word document", api.saveWordAs)
          },
          {
            label: "PowerPoint slides (.pptx)",
            icon: "slides",
            run: () => void this.exportOffice("pptx", "PowerPoint slides", api.savePptxAs)
          },
          {
            label: "Excel spreadsheet (.xlsx)",
            icon: "table",
            run: () => void this.exportOffice("xlsx", "Excel spreadsheet", api.saveXlsxAs)
          },
          {
            label: "Print or save as PDF",
            icon: "printer",
            run: () => this.exportPdf()
          }
        ],
        "Export document",
        false,
        this.exportBtn
      );
    });

    const closeBtn = this.iconBtn("x", "Close document panel", () => this.setOpen(false));
    actions.append(this.undoBtn, this.redoBtn, this.copyBtn, this.exportBtn, closeBtn);

    head.append(titleWrap, modeSwitch, actions);

    // ── Status / update banner ──────────────────────────────────────────────
    this.banner = document.createElement("div");
    this.banner.className = "doc-editor-banner";
    this.banner.hidden = true;
    const bannerSpark = icon("spark", 13);
    this.bannerText = document.createElement("span");
    this.bannerText.className = "doc-editor-banner-text";
    this.bannerUndoBtn = document.createElement("button");
    this.bannerUndoBtn.type = "button";
    this.bannerUndoBtn.className = "doc-editor-banner-undo";
    this.bannerUndoBtn.textContent = "Undo";
    this.bannerUndoBtn.addEventListener("click", () => {
      this.undo();
      this.hideBanner();
    });
    this.banner.append(bannerSpark, this.bannerText, this.bannerUndoBtn);

    // ── Body (Preview + Edit + Floating Selection Bar) ──────────────────────
    this.body = document.createElement("div");
    this.body.className = "doc-editor-body";

    this.previewEl = document.createElement("div");
    this.previewEl.className = "doc-editor-preview markdown-body";
    this.previewEl.addEventListener("mouseup", () => {
      window.setTimeout(() => this.capturePreviewSelection(), 10);
    });
    this.previewEl.addEventListener("keyup", () => this.capturePreviewSelection());

    this.textarea = document.createElement("textarea");
    this.textarea.className = "doc-editor-textarea";
    this.textarea.placeholder = "Start typing your document here, or open any Chat answer side by side...";
    this.textarea.hidden = true;
    this.textarea.addEventListener("input", () => {
      this.content = this.textarea.value;
      if (!this.titleManual) {
        this.title = deriveDocTitle(this.content);
        this.titleInput.value = this.title;
      }
      this.syncStats();
      this.syncToolbar();
      this.scheduleHistoryPush();
      this.emitChange();
    });
    this.textarea.addEventListener("mouseup", () => {
      window.setTimeout(() => this.captureTextareaSelection(), 10);
    });
    this.textarea.addEventListener("keyup", () => this.captureTextareaSelection());

    // Floating AI Edit Bar for highlighted text
    this.selectionBar = document.createElement("div");
    this.selectionBar.className = "doc-selection-bar";
    this.selectionBar.hidden = true;
    this.selectionBar.addEventListener("mousedown", (event) => {
      if (event.target !== this.selectionInput) event.preventDefault();
    });

    const chipsRow = document.createElement("div");
    chipsRow.className = "doc-selection-chips";
    for (const action of DOC_QUICK_ACTIONS) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "doc-selection-chip";
      chip.textContent = action.label;
      chip.title = action.instruction;
      chip.addEventListener("click", () => this.submitSelectionEdit(action.instruction));
      chipsRow.appendChild(chip);
    }

    const customRow = document.createElement("div");
    customRow.className = "doc-selection-custom";
    this.selectionInput = document.createElement("input");
    this.selectionInput.type = "text";
    this.selectionInput.className = "doc-selection-input";
    this.selectionInput.placeholder = "Ask AI to change this part...";
    this.selectionInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        this.submitSelectionEdit(this.selectionInput.value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        this.hideSelectionBar();
      }
    });
    this.selectionSendBtn = document.createElement("button");
    this.selectionSendBtn.type = "button";
    this.selectionSendBtn.className = "doc-selection-send";
    this.selectionSendBtn.title = "Apply edit";
    this.selectionSendBtn.appendChild(icon("arrowUp", 14));
    this.selectionSendBtn.addEventListener("click", () => this.submitSelectionEdit(this.selectionInput.value));
    customRow.append(this.selectionInput, this.selectionSendBtn);

    this.selectionBar.append(chipsRow, customRow);
    this.body.append(this.previewEl, this.textarea, this.selectionBar);

    // Dismiss the selection bar when clicking outside the document body.
    document.addEventListener("mousedown", (event) => {
      if (this.selectionBar.hidden) return;
      const target = event.target as Node | null;
      if (target && (this.selectionBar.contains(target) || this.body.contains(target))) return;
      this.hideSelectionBar();
    });

    // ── Footer (Whole-doc AI bar + stats) ───────────────────────────────────
    const foot = document.createElement("div");
    foot.className = "doc-editor-foot";

    const wholeRow = document.createElement("div");
    wholeRow.className = "doc-whole-row";
    const wholeSpark = icon("spark", 14);
    wholeSpark.classList.add("doc-whole-spark");
    this.wholeInput = document.createElement("input");
    this.wholeInput.type = "text";
    this.wholeInput.className = "doc-whole-input";
    this.wholeInput.placeholder = "Ask AI to revise this whole document...";
    this.wholeInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        this.submitWholeEdit(this.wholeInput.value);
      }
    });
    this.wholeSendBtn = document.createElement("button");
    this.wholeSendBtn.type = "button";
    this.wholeSendBtn.className = "doc-whole-send";
    this.wholeSendBtn.title = "Revise document";
    this.wholeSendBtn.appendChild(icon("arrowUp", 14));
    this.wholeSendBtn.addEventListener("click", () => this.submitWholeEdit(this.wholeInput.value));
    wholeRow.append(wholeSpark, this.wholeInput, this.wholeSendBtn);

    const metaRow = document.createElement("div");
    metaRow.className = "doc-meta-row";
    this.statsEl = document.createElement("span");
    this.statsEl.className = "doc-stats";
    const hint = document.createElement("span");
    hint.className = "doc-hint";
    hint.textContent = "Highlight any text to edit just that part with AI";
    metaRow.append(this.statsEl, hint);

    foot.append(wholeRow, metaRow);

    // Keyboard Undo / Redo inside the panel when not editing an input.
    this.node.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !this.selectionBar.hidden) {
        this.hideSelectionBar();
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.target === this.titleInput || event.target === this.selectionInput || event.target === this.wholeInput) {
        return;
      }
      if (event.target === this.textarea) return; // let native textarea undo work in Edit mode
      if (event.key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        this.undo();
      } else if (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey)) {
        event.preventDefault();
        this.redo();
      }
    });

    this.node.append(head, this.banner, this.body, foot);
    this.applyWidth();
    this.renderContent();
    this.syncToolbar();
  }

  private iconBtn(glyph: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "doc-editor-btn";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.appendChild(icon(glyph, 15));
    btn.addEventListener("click", onClick);
    return btn;
  }

  /** Whether the active chat currently has the document panel open. */
  isOpen(): boolean {
    return this.open;
  }

  /** Whether the Chat side is currently visible on screen (hidden on Code side). */
  setSideVisible(on: boolean): void {
    this.visible = on;
    this.syncVisibility();
  }

  /** Snapshot of the current document for saving inside `StoredThread.doc`. */
  snapshot(): DocState | undefined {
    if (!this.content.trim() && !this.open) return undefined;
    return { title: this.title, content: this.content, open: this.open };
  }

  /** Load a chat's saved document state (called when switching chats). */
  load(state: DocState | null | undefined): void {
    this.clearTimers();
    this.hideSelectionBar();
    this.hideBanner();
    this.content = state?.content ?? "";
    this.title = state?.title?.trim() || deriveDocTitle(this.content);
    this.titleManual = Boolean(state?.title?.trim() && state.title !== deriveDocTitle(this.content));
    this.titleInput.value = this.title;
    this.open = Boolean(state?.open);
    this.history.reset(this.content);
    this.setMode(this.content.trim() ? "preview" : "edit");
    this.renderContent();
    this.syncToolbar();
    this.syncVisibility();
  }

  /** Open the side-by-side panel loaded with a Chat answer's text. */
  openWith(content: string, title?: string): void {
    const next = content.trim();
    const sameDoc = next === this.content.trim();
    if (!sameDoc && this.content.trim()) {
      this.history.push(this.content);
    }
    this.content = next;
    this.title = title?.trim() || deriveDocTitle(this.content);
    this.titleManual = Boolean(title?.trim());
    this.titleInput.value = this.title;
    if (this.history.versionInfo().total === 1 && !this.history.current()) {
      this.history.reset(this.content);
    } else {
      this.history.push(this.content);
    }
    this.setMode("preview");
    this.setOpen(true);
    this.renderContent();
    this.syncToolbar();
    this.emitChange();
  }

  /** Toggle the panel from the Chat composer's Document chip. */
  toggle(fallbackContent?: string): void {
    if (this.open) {
      this.setOpen(false);
      return;
    }
    if (!this.content.trim() && fallbackContent?.trim()) {
      this.openWith(fallbackContent);
      return;
    }
    if (!this.content.trim()) {
      this.setMode("edit");
    }
    this.setOpen(true);
    if (!this.content.trim()) {
      window.setTimeout(() => this.textarea.focus(), 20);
    }
  }

  setOpen(open: boolean): void {
    if (this.open === open) {
      this.syncVisibility();
      return;
    }
    this.open = open;
    if (!open) this.hideSelectionBar();
    this.syncVisibility();
    this.callbacks.onOpenChange(open);
    this.emitChange();
    window.dispatchEvent(new Event("resize"));
  }

  setBusy(busy: boolean, label?: string): void {
    this.busy = busy;
    this.wholeInput.disabled = busy;
    this.wholeSendBtn.disabled = busy;
    this.selectionInput.disabled = busy;
    this.selectionSendBtn.disabled = busy;
    this.node.classList.toggle("is-busy", busy);
    if (busy) {
      this.hideSelectionBar();
      this.showBanner(label || "Updating document…", false);
    } else if (this.banner.classList.contains("is-working")) {
      this.hideBanner();
    }
  }

  /**
   * Apply the AI's reply to a pending edit requested from the Document Editor.
   * Returns true if the document was updated.
   */
  applyAiReply(reply: string, pending: PendingDocEdit): boolean {
    const parsed = extractDocUpdate(reply, pending.mode);
    if (!parsed || !parsed.updated.trim()) {
      this.setBusy(false);
      return false;
    }

    let nextContent: string;
    if (pending.mode === "selection" && parsed.kind === "selection") {
      let range = pending.range;
      if (this.content !== pending.baseContent && pending.selectedText) {
        range = findSelectionRange(this.content, pending.selectedText) ?? undefined;
      }
      if (!range) {
        this.setBusy(false);
        showToast("Could not match the highlighted spot — use 'Edit side by side' on the reply", true);
        return false;
      }
      nextContent = spliceEdit(this.content, range, parsed.updated);
    } else {
      nextContent = parsed.updated;
    }

    this.flushHistoryTimer();
    this.history.push(this.content);
    this.content = nextContent;
    this.history.push(this.content);

    if (!this.titleManual) {
      this.title = deriveDocTitle(this.content);
      this.titleInput.value = this.title;
    }

    this.setBusy(false);
    if (!this.open) this.setOpen(true);
    this.renderContent();
    this.syncToolbar();
    this.emitChange();
    this.flashUpdated();
    this.showBanner("Document updated", true);
    return true;
  }

  private setMode(next: "preview" | "edit"): void {
    if (this.mode === next) return;
    if (this.mode === "edit") this.flushHistoryTimer();
    this.mode = next;
    this.hideSelectionBar();
    this.previewTab.classList.toggle("active", next === "preview");
    this.previewTab.setAttribute("aria-selected", String(next === "preview"));
    this.editTab.classList.toggle("active", next === "edit");
    this.editTab.setAttribute("aria-selected", String(next === "edit"));
    this.previewEl.hidden = next !== "preview";
    this.textarea.hidden = next !== "edit";
    if (next === "preview") {
      this.renderPreview();
    } else {
      this.textarea.value = this.content;
      this.textarea.focus();
    }
  }

  private renderContent(): void {
    this.textarea.value = this.content;
    this.renderPreview();
    this.syncStats();
  }

  private renderPreview(): void {
    if (!this.content.trim()) {
      this.previewEl.replaceChildren();
      const empty = document.createElement("div");
      empty.className = "doc-editor-empty";
      const h = document.createElement("h3");
      h.textContent = "Your document sheet";
      const p = document.createElement("p");
      p.textContent =
        "Write directly here, or click the side-by-side button under any Chat answer to edit essays, resumes, emails, or Research reports.";
      const startBtn = document.createElement("button");
      startBtn.type = "button";
      startBtn.className = "doc-editor-empty-btn";
      startBtn.textContent = "Start typing";
      startBtn.addEventListener("click", () => this.setMode("edit"));
      empty.append(h, p, startBtn);
      this.previewEl.appendChild(empty);
      return;
    }
    this.previewEl.innerHTML = renderMarkdown(this.content);
    void drawDiagrams(this.previewEl);
  }

  private syncStats(): void {
    this.statsEl.textContent = docStats(this.content).label;
  }

  private syncToolbar(): void {
    const { version, total } = this.history.versionInfo();
    const hasContent = Boolean(this.content.trim());
    this.undoBtn.disabled = !this.history.canUndo();
    this.undoBtn.title = this.history.canUndo() ? `Undo (v${version} of ${total})` : "Nothing to undo";
    this.redoBtn.disabled = !this.history.canRedo();
    this.redoBtn.title = this.history.canRedo() ? `Redo (v${version} of ${total})` : "Nothing to redo";
    this.copyBtn.disabled = !hasContent;
    this.exportBtn.disabled = !hasContent;
    this.wholeInput.placeholder = hasContent
      ? "Ask AI to revise this whole document..."
      : "Ask AI to draft a document (e.g. a cover letter or essay)...";
  }

  private syncVisibility(): void {
    const show = this.visible && this.open;
    this.node.hidden = !show;
    this.grip.hidden = !show;
  }

  private capturePreviewSelection(): void {
    if (this.busy || this.mode !== "preview" || !this.content.trim()) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      this.hideSelectionBar();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!this.previewEl.contains(range.commonAncestorContainer)) {
      this.hideSelectionBar();
      return;
    }
    const selectedText = sel.toString().trim();
    if (selectedText.length < 2) {
      this.hideSelectionBar();
      return;
    }

    // Grab nearby text around the selection to disambiguate repeated phrases.
    let contextBefore = "";
    let contextAfter = "";
    try {
      const pre = document.createRange();
      pre.selectNodeContents(this.previewEl);
      pre.setEnd(range.startContainer, range.startOffset);
      contextBefore = pre.toString().slice(-60);

      const post = document.createRange();
      post.selectNodeContents(this.previewEl);
      post.setStart(range.endContainer, range.endOffset);
      contextAfter = post.toString().slice(0, 60);
    } catch {
      /* context is optional */
    }

    const mapped = findSelectionRange(this.content, selectedText, contextBefore, contextAfter);
    if (!mapped) {
      this.hideSelectionBar();
      return;
    }
    this.activeSelection = {
      text: this.content.slice(mapped.start, mapped.end),
      range: mapped
    };
    const rect = range.getBoundingClientRect();
    this.showSelectionBarAt(rect);
  }

  private captureTextareaSelection(): void {
    if (this.busy || this.mode !== "edit") return;
    const start = this.textarea.selectionStart;
    const end = this.textarea.selectionEnd;
    if (end - start < 2) {
      this.hideSelectionBar();
      return;
    }
    const selected = this.content.slice(start, end);
    if (selected.trim().length < 2) {
      this.hideSelectionBar();
      return;
    }
    this.activeSelection = { text: selected, range: { start, end } };
    this.showSelectionBarPinnedTop();
  }

  private showSelectionBarAt(rect: DOMRect): void {
    const bodyRect = this.body.getBoundingClientRect();
    this.selectionBar.hidden = false;
    this.selectionInput.value = "";
    const barW = Math.min(this.selectionBar.offsetWidth || 420, bodyRect.width - 24);
    const barH = this.selectionBar.offsetHeight || 78;
    const relTop = rect.top - bodyRect.top + this.body.scrollTop;
    const relLeft = rect.left - bodyRect.left + rect.width / 2 - barW / 2;
    const clampedLeft = Math.max(12, Math.min(relLeft, bodyRect.width - barW - 12));
    // Prefer above the highlight; flip below if too close to the top of the scroll viewport.
    const aboveTop = relTop - barH - 10;
    const top = aboveTop >= this.body.scrollTop + 8 ? aboveTop : relTop + rect.height + 10;
    this.selectionBar.style.left = `${Math.round(clampedLeft)}px`;
    this.selectionBar.style.top = `${Math.round(top)}px`;
  }

  private showSelectionBarPinnedTop(): void {
    const bodyRect = this.body.getBoundingClientRect();
    this.selectionBar.hidden = false;
    this.selectionInput.value = "";
    const barW = Math.min(this.selectionBar.offsetWidth || 420, bodyRect.width - 24);
    const left = Math.max(12, Math.round((bodyRect.width - barW) / 2));
    this.selectionBar.style.left = `${left}px`;
    this.selectionBar.style.top = `${this.body.scrollTop + 12}px`;
  }

  private hideSelectionBar(): void {
    this.selectionBar.hidden = true;
    this.activeSelection = null;
  }

  private submitSelectionEdit(rawInstruction: string): void {
    const instruction = rawInstruction.trim();
    if (!instruction || !this.activeSelection || this.busy) return;
    const { text, range } = this.activeSelection;
    const pending: PendingDocEdit = {
      mode: "selection",
      instruction,
      baseContent: this.content,
      range,
      selectedText: text
    };
    const prompt = buildDocEditPrompt({ title: this.title, content: this.content }, instruction, { text });
    this.hideSelectionBar();
    window.getSelection()?.removeAllRanges();
    this.setBusy(true, `Updating highlighted part…`);
    this.callbacks.onAskAi(prompt, pending);
  }

  private submitWholeEdit(rawInstruction: string): void {
    const instruction = rawInstruction.trim();
    if (!instruction || this.busy) return;
    this.wholeInput.value = "";
    const pending: PendingDocEdit = {
      mode: "whole",
      instruction,
      baseContent: this.content
    };
    const prompt = this.content.trim()
      ? buildDocEditPrompt({ title: this.title, content: this.content }, instruction)
      : [
          `Write a complete document for me: ${instruction}`,
          "",
          "Return the full document wrapped inside <doc_replace>...</doc_replace> tags (use clean Markdown headings and formatting). You may add one short sentence after the closing tag."
        ].join("\n");
    this.setBusy(true, this.content.trim() ? "Revising document…" : "Drafting document…");
    this.callbacks.onAskAi(prompt, pending);
  }

  private undo(): void {
    this.flushHistoryTimer();
    const prev = this.history.undo();
    if (prev === null) return;
    this.content = prev;
    if (!this.titleManual) {
      this.title = deriveDocTitle(this.content);
      this.titleInput.value = this.title;
    }
    this.renderContent();
    this.syncToolbar();
    this.emitChange();
  }

  private redo(): void {
    this.flushHistoryTimer();
    const next = this.history.redo();
    if (next === null) return;
    this.content = next;
    if (!this.titleManual) {
      this.title = deriveDocTitle(this.content);
      this.titleInput.value = this.title;
    }
    this.renderContent();
    this.syncToolbar();
    this.emitChange();
  }

  private async copyAll(): Promise<void> {
    if (!this.content.trim()) return;
    try {
      await navigator.clipboard.writeText(this.content);
      this.copyBtn.replaceChildren(icon("check", 15));
      this.copyBtn.classList.add("copied");
      window.setTimeout(() => {
        this.copyBtn.replaceChildren(icon("copy", 15));
        this.copyBtn.classList.remove("copied");
      }, 1200);
    } catch {
      showToast("Could not copy to clipboard", true);
    }
  }

  private async exportOffice(
    ext: "docx" | "pptx" | "xlsx",
    label: string,
    save: (markdown: string, suggestedName: string) => Promise<string | null>
  ): Promise<void> {
    if (!this.content.trim()) return;
    const suggested = answerFileName(this.titleManual ? this.title : this.content, ext);
    try {
      const saved = await save(this.content, suggested);
      if (saved) showToast(`Saved ${fileNameFromPath(saved)}`);
    } catch (error) {
      showToast(`Could not save the ${label}: ${String(error)}`, true);
    }
  }

  private exportPdf(): void {
    if (!this.content.trim()) return;
    document.getElementById("print-sheet")?.remove();
    const sheet = document.createElement("div");
    sheet.id = "print-sheet";
    sheet.innerHTML = renderMarkdown(this.content);
    void drawDiagrams(sheet);
    document.body.appendChild(sheet);
    document.body.classList.add("printing-answer");
    const prevTitle = document.title;
    document.title = answerFileName(this.titleManual ? this.title : this.content, "pdf").replace(/\.pdf$/, "");
    const done = () => {
      sheet.remove();
      document.body.classList.remove("printing-answer");
      document.title = prevTitle;
    };
    window.addEventListener("afterprint", done, { once: true });
    window.print();
  }

  private showBanner(text: string, allowUndo: boolean): void {
    if (this.bannerTimer) window.clearTimeout(this.bannerTimer);
    this.banner.hidden = false;
    this.banner.classList.toggle("is-working", !allowUndo);
    this.bannerText.textContent = text;
    this.bannerUndoBtn.hidden = !allowUndo || !this.history.canUndo();
    if (allowUndo) {
      this.bannerTimer = window.setTimeout(() => this.hideBanner(), 7000);
    }
  }

  private hideBanner(): void {
    if (this.bannerTimer) {
      window.clearTimeout(this.bannerTimer);
      this.bannerTimer = undefined;
    }
    this.banner.hidden = true;
    this.banner.classList.remove("is-working");
  }

  private flashUpdated(): void {
    this.body.classList.remove("doc-flash");
    void this.body.offsetWidth;
    this.body.classList.add("doc-flash");
    window.setTimeout(() => this.body.classList.remove("doc-flash"), 900);
  }

  private scheduleHistoryPush(): void {
    if (this.editSnapshotTimer) window.clearTimeout(this.editSnapshotTimer);
    this.editSnapshotTimer = window.setTimeout(() => {
      this.editSnapshotTimer = undefined;
      this.history.push(this.content);
      this.syncToolbar();
    }, 650);
  }

  private flushHistoryTimer(): void {
    if (!this.editSnapshotTimer) return;
    window.clearTimeout(this.editSnapshotTimer);
    this.editSnapshotTimer = undefined;
    this.history.push(this.content);
  }

  private clearTimers(): void {
    if (this.editSnapshotTimer) {
      window.clearTimeout(this.editSnapshotTimer);
      this.editSnapshotTimer = undefined;
    }
    if (this.bannerTimer) {
      window.clearTimeout(this.bannerTimer);
      this.bannerTimer = undefined;
    }
  }

  private emitChange(): void {
    this.callbacks.onChange({
      title: this.title,
      content: this.content,
      open: this.open
    });
  }

  private loadWidth(): number {
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= MIN_WIDTH) return saved;
    } catch {
      /* ignore blocked storage */
    }
    return 490;
  }

  private applyWidth(): void {
    const maxW = Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.52));
    const clamped = Math.max(MIN_WIDTH, Math.min(this.widthPx, maxW));
    this.node.style.width = `${clamped}px`;
  }

  private installResize(): void {
    this.grip.addEventListener("mousedown", (startEvent) => {
      startEvent.preventDefault();
      const startX = startEvent.clientX;
      const startW = this.node.getBoundingClientRect().width;
      this.grip.classList.add("dragging");
      document.body.classList.add("resizing");
      const onMove = (moveEvent: MouseEvent) => {
        const delta = startX - moveEvent.clientX;
        const maxW = Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.72));
        this.widthPx = Math.max(MIN_WIDTH, Math.min(startW + delta, maxW));
        this.node.style.width = `${Math.round(this.widthPx)}px`;
      };
      const onUp = () => {
        this.grip.classList.remove("dragging");
        document.body.classList.remove("resizing");
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        try {
          localStorage.setItem(WIDTH_KEY, String(Math.round(this.widthPx)));
        } catch {
          /* ignore */
        }
        window.dispatchEvent(new Event("resize"));
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }
}
