import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import "./terminal-panel.css";
import { api } from "../ipc";

/** What a panel runs: the HORMACHUELOS CLI, or the Devin CLI (Devin mode) - never plain PowerShell or CMD. */
export type Shell = "horma" | "devin";

/** Each kind's words: tab name, loading cover, empty note, the + New tip, and the hint when a session ends. */
const TEXT: Record<Shell, { label: string; cover: string; starting: string; empty: string; add: string; ended: string }> = {
  horma: {
    label: "Horma",
    cover: "HORMACHUELOS",
    starting: "Starting CLI",
    empty: "Open a HORMACHUELOS CLI session. It runs inside the app - no console window opens.",
    add: "Open another HORMACHUELOS CLI session",
    ended: "If the CLI is missing, install it: npm install -g hormachuelos"
  },
  devin: {
    label: "Devin",
    cover: "Devin",
    starting: "Starting Devin",
    empty: "Open a Devin session. It runs inside the app, signed in with your own Devin account.",
    add: "Open another Devin session",
    ended: "If Devin is missing, install it: docs.devin.ai/cli"
  }
};

interface Tab {
  id: number;
  shell: Shell;
  term: Terminal;
  fit: FitAddon;
  host: HTMLElement;
  button: HTMLButtonElement;
  exited: boolean;
  /** The "HORMACHUELOS / Starting CLI" cover, until the CLI draws something. */
  loader: HTMLElement | null;
}

/** True when terminal output holds visible text, not just control codes (clear screen, hide cursor). */
function hasVisibleText(data: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /\S/.test(data.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-_]/g, ""));
}

function buildLoader(shell: Shell): HTMLElement {
  const loader = document.createElement("div");
  loader.className = "term-loader";
  const name = document.createElement("div");
  name.className = "term-loader-name";
  name.textContent = TEXT[shell].cover;
  const line = document.createElement("div");
  line.className = "term-loader-line";
  line.textContent = TEXT[shell].starting;
  const bar = document.createElement("div");
  bar.className = "term-loader-bar";
  loader.setAttribute("role", "status");
  loader.append(name, line, bar);
  return loader;
}

/** CLI mode (or Devin mode): CLI sessions inside the app, never a plain shell. */
export class TerminalPanel {
  /** Sessions left from before a page reload are closed once, before any panel opens a tab. */
  private static reset: Promise<void> | null = null;
  node: HTMLElement;
  private tabs: Tab[] = [];
  private active: Tab | null = null;
  private bar: HTMLElement;
  private stage: HTMLElement;
  private empty: HTMLElement;
  /** Output that arrived before its tab existed, by session id. */
  private early = new Map<number, string>();
  /** CLI -> Chat: the host carries the newest CLI session into a new chat. */
  onSendToChat: (() => void) | null = null;
  /** Tabs still starting, so showing the view never adds a second, empty one. */
  private opening = 0;
  /** Monotonic per-panel counter so closing an earlier tab never creates duplicate numbers. */
  private nextNum = 1;
  /** Called when the last tab is closed, so the view can leave the empty pane. */
  onEmpty: (() => void) | null = null;

  constructor(private shell: Shell = "horma") {
    TerminalPanel.reset ??= api.termReset().catch(() => {});
    this.node = document.createElement("div");
    this.node.className = "term-panel";
    this.node.hidden = true;
    this.bar = document.createElement("div");
    this.bar.className = "term-tabs";
    const actions = document.createElement("div");
    actions.className = "term-new";
    const add = document.createElement("button");
    add.type = "button";
    add.textContent = "+ New";
    add.title = TEXT[shell].add;
    add.addEventListener("click", () => void this.open(this.shell));
    // Send to Chat reads the HORMACHUELOS CLI's own saved session, so only its panel has it.
    if (shell === "horma") {
      const toChat = document.createElement("button");
      toChat.type = "button";
      toChat.textContent = "Send to Chat";
      toChat.title = "Carry the newest CLI session into a new chat";
      toChat.addEventListener("click", () => this.onSendToChat?.());
      actions.appendChild(toChat);
    }
    actions.appendChild(add);
    this.stage = document.createElement("div");
    this.stage.className = "term-stage";
    this.empty = document.createElement("div");
    this.empty.className = "empty-note";
    this.empty.textContent = TEXT[shell].empty;
    this.stage.appendChild(this.empty);
    const top = document.createElement("div");
    top.className = "term-top";
    top.append(this.bar, actions);
    this.node.append(top, this.stage);

    void listen<{ id: number; data: string }>("term-data", ({ payload }) => {
      const tab = this.tabs.find((item) => item.id === payload.id);
      if (!tab) {
        // The CLI spoke before its tab finished opening: keep it for the tab. Only
        // while this panel is opening one - the other panel's sessions are not ours.
        if (this.opening > 0) this.early.set(payload.id, (this.early.get(payload.id) ?? "") + payload.data);
        return;
      }
      tab.term.write(payload.data);
      if (tab.loader && hasVisibleText(payload.data)) this.hideLoader(tab);
    });
    void listen<number>("term-exit", ({ payload }) => {
      const tab = this.tabs.find((item) => item.id === payload);
      if (!tab) return;
      this.hideLoader(tab);
      tab.exited = true;
      tab.term.write(
        `\r\n\x1b[90m[session ended - close this tab or press + New. ${TEXT[this.shell].ended}]\x1b[0m\r\n`
      );
      tab.button.classList.add("exited");
    });
    new ResizeObserver(() => this.refit()).observe(this.stage);
  }

  /** Show or hide the CLI view (CLI mode). The first show starts a session. */
  toggle(open: boolean) {
    this.node.hidden = !open;
    if (!open) return;
    if (this.tabs.length === 0 && this.opening === 0) void this.open(this.shell);
    else {
      this.refit();
      this.active?.term.focus();
    }
  }

  /** Chat -> CLI: a new CLI tab that starts by reading this chat (handoff.ts). */
  continueFromChat(chat: string) {
    this.node.hidden = false;
    void this.open(this.shell, chat);
  }

  private async open(shell: Shell, handoff: string | null = null) {
    this.opening++;
    try {
      await this.start(shell, handoff);
    } finally {
      this.opening--;
    }
  }

  private async start(shell: Shell, handoff: string | null) {
    const styles = getComputedStyle(document.documentElement);
    const term = new Terminal({
      fontFamily: styles.getPropertyValue("--font-code") || "Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: { background: "#0c0c0e", foreground: "#e6e6e6", cursor: styles.getPropertyValue("--accent") || "#0f9d76" }
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const host = document.createElement("div");
    host.className = "term-host";
    this.empty.hidden = true;
    this.stage.appendChild(host);
    term.open(host);
    // WebGL draws block and quadrant characters itself, so the CLI's logo and panels
    // line up even when the font lacks those glyphs (Menlo on macOS). DOM fallback if no WebGL.
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      /* DOM renderer still works */
    }
    fit.fit();
    const loader = buildLoader(shell);
    host.appendChild(loader);
    // Ctrl+C copies when text is selected; with nothing selected it stops the running command.
    term.attachCustomKeyEventHandler((event) => {
      if (event.type === "keydown" && !event.altKey && !event.metaKey && event.ctrlKey) {
        const key = event.key.toLowerCase();
        if (key === "c" && term.hasSelection()) {
          void navigator.clipboard.writeText(term.getSelection());
          term.clearSelection();
          return false;
        }
        if (key === "v") {
          void navigator.clipboard.readText().then((text) => term.paste(text));
          return false;
        }
      }
      return true;
    });

    let id: number;
    try {
      await TerminalPanel.reset;
      id = await api.termOpen(shell, term.cols, term.rows, handoff);
      if (typeof id !== "number") throw new Error("terminals only run in the HORMACHUELOS desktop app, not in a web browser");
    } catch (error) {
      term.write(`\x1b[31mCould not start ${TEXT[shell].label}: ${String(error)}\x1b[0m\r\n`);
      id = -1;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "term-tab";
    const name = document.createElement("span");
    const num = this.nextNum++;
    name.textContent = `${TEXT[shell].label} ${num}`;
    const close = document.createElement("span");
    close.className = "term-close";
    close.textContent = "×";
    close.title = "Close terminal";
    button.append(name, close);
    const tab: Tab = { id, shell, term, fit, host, button, exited: id < 0, loader };
    // A start that failed has its red message to show, not a loading screen.
    if (id < 0) this.hideLoader(tab);
    const early = this.early.get(id);
    if (early !== undefined) {
      this.early.delete(id);
      term.write(early);
      if (hasVisibleText(early)) this.hideLoader(tab);
    }
    // Never a cover that outstays its welcome, whatever the CLI prints.
    window.setTimeout(() => this.hideLoader(tab), 30_000);
    button.addEventListener("click", (event) => {
      if (event.target === close) this.close(tab);
      else this.select(tab);
    });
    this.bar.appendChild(button);
    this.tabs.push(tab);
    if (id >= 0) {
      term.onData((data) => void api.termWrite(id, data).catch(() => {}));
      term.onResize(({ cols, rows }) => void api.termResize(id, cols, rows).catch(() => {}));
    }
    this.select(tab);
  }

  /** Fade the loading cover out, then drop it. */
  private hideLoader(tab: Tab) {
    const loader = tab.loader;
    if (!loader) return;
    tab.loader = null;
    loader.classList.add("done");
    window.setTimeout(() => loader.remove(), 350);
  }

  private select(tab: Tab) {
    this.active = tab;
    for (const item of this.tabs) {
      item.host.hidden = item !== tab;
      item.button.classList.toggle("active", item === tab);
    }
    this.refit();
    tab.term.focus();
  }

  private close(tab: Tab) {
    if (!tab.exited) void api.termClose(tab.id).catch(() => {});
    tab.term.dispose();
    tab.host.remove();
    tab.button.remove();
    this.tabs = this.tabs.filter((item) => item !== tab);
    if (this.active === tab) {
      const next = this.tabs[this.tabs.length - 1];
      if (next) this.select(next);
      else {
        this.active = null;
        this.empty.hidden = false;
        this.onEmpty?.();
      }
    }
  }

  private refit() {
    // A hidden panel measures 0x0; fitting then would shrink the shell to nothing.
    if (!this.active || this.stage.offsetWidth === 0) return;
    this.active.fit.fit();
  }
}
