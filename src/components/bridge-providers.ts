import "./bridge-providers.css";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api } from "../ipc";
import { icon } from "./icons";
import { bridgeMark } from "./bridge-picker";
import {
  BRIDGE_THIRD_PARTY,
  SECRET_PLACEHOLDER,
  checkedAgo,
  instanceIdFor,
  newInstance,
  connection,
  providerLine,
  shownVersion,
  validEnvName,
  validInstanceId,
  type BridgeDriver,
  type EnvVar,
  type ProviderInstance,
  type ProviderStatus,
  type SignInMethod
} from "../bridge";

const THIRD_PARTY = BRIDGE_THIRD_PARTY;
/** Drivers whose OAuth/sign-in runs only in their own terminal/app, never inside Bridge. */
const BLOCKED_IN_APP_AUTH = new Set([
  "claude",
  "pi",
  "antigravity",
  "gemini",
  "opencode",
  "kilo",
  "cline",
  "commandcode",
  "acp"
]);
/** Providers that prohibit multiple instances or alternate profile folders on one PC. */
const SINGLE_INSTANCE = new Set(["antigravity", "gemini"]);

/** The accent colours offered, after T3 Code's picker (its default is the first). */
const ACCENTS = ["#2563eb", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#64748b"];

/** One text field of a driver's Runtime section. */
interface Field {
  key: "binaryPath" | "homePath" | "autoCompactWindow" | "launchArgs";
  title: string;
  description: string;
  placeholder: string;
  /** A check on what was typed; returns the problem in plain words, or "". */
  check?: (value: string) => string;
}

/** A driver's Runtime fields, worded like T3 Code's settings for it. */
function runtimeFields(driver: BridgeDriver): Field[] {
  const custom = driver.id === "acp";
  const fields: Field[] = [
    custom
      ? { key: "binaryPath", title: "Executable", description: "Executable name or path on this PC.", placeholder: "e.g. my-agent" }
      : {
          key: "binaryPath",
          title: "Binary path",
          description: `Path to the ${driver.name} binary used by this instance.`,
          placeholder: driver.program
        }
  ];
  if (!SINGLE_INSTANCE.has(driver.id) && driver.homeEnv) {
    const what: Record<string, string> = {
      claude: "Custom Claude home and config directory. Keeps .claude.json and .claude separate.",
      codex: "Custom Codex home and config directory."
    };
    fields.push({
      key: "homePath",
      title: `${driver.homeEnv} path`,
      description: what[driver.id] ?? `Custom ${driver.name} config directory. Keeps this account's sign-in separate.`,
      placeholder: driver.homeDefault
    });
  } else if (!SINGLE_INSTANCE.has(driver.id) && driver.homeFlag) {
    fields.push({
      key: "homePath",
      title: "Data folder",
      description: `Custom ${driver.name} data directory (${driver.homeFlag}). Keeps this account's sign-in separate.`,
      placeholder: driver.homeDefault
    });
  }
  if (driver.id === "claude") {
    fields.push({
      key: "autoCompactWindow",
      title: "Auto-compact after",
      description: "Compact after 100,000 to 1,000,000 tokens. Leave empty to use Claude's default.",
      placeholder: "e.g. 300000",
      check: (value) => {
        if (!value) return "";
        const tokens = Number(value);
        return Number.isInteger(tokens) && tokens >= 100_000 && tokens <= 1_000_000 ? "" : "Use a whole number from 100000 to 1000000.";
      }
    });
  }
  const startsWith: Record<string, string> = {
    codex: "Additional CLI arguments passed to codex app-server on session start.",
    pi: "Additional CLI arguments passed to pi --mode rpc on session start."
  };
  fields.push({
    key: "launchArgs",
    title: custom ? "Arguments" : "Launch arguments",
    description: custom
      ? "The arguments that start its ACP mode, e.g. acp."
      : (startsWith[driver.id] ?? "Additional CLI arguments passed on session start."),
    placeholder: custom ? "acp" : driver.id === "claude" ? "e.g. --chrome" : ""
  });
  return fields;
}

/**
 * The Bridge side's Providers page, after T3 Code's: every coding agent set up
 * on the left (version, an update arrow when a newer one is out, sign-in, an
 * on/off switch), the picked one's details on the right (status, display name
 * and accent colour, its Runtime settings, its environment variables). Add
 * provider sets up another one, e.g. a second Codex account with its own home.
 */
/** What a provider check does (bridge/mod.rs check_instance), in its order. */
const CHECK_STEPS = [
  "Looking for each program on this PC",
  "Reading the installed versions",
  "Checking that you are signed in",
  "Listing the models each provider offers"
];
/** How long each step's words stay up. */
const CHECK_STEP_MS = 1800;

export class BridgeProvidersView {
  private root: HTMLElement | null = null;
  private list: ProviderStatus[] = [];
  private drivers: BridgeDriver[] = [];
  private picked: string | null = null;
  private checking = false;
  /** When the running check began: every "checking" line shows the same step. */
  private checkStartedMs = 0;
  private loaded = false;
  private checkSeq = 0;
  private disposed = false;
  private note = "";
  /** Updates running: instance id -> what it is doing. */
  private updating = new Map<string, string>();
  private revealed = new Set<string>();
  private timer = 0;
  /** The sign-in under way (one at a time, as in T3 Code). `flow` is 0 until it has started. */
  private signIn: { instance: string; flow: number; kind: SignInMethod["kind"] } | null = null;
  /** How the last sign-in ended, per instance, when it did not succeed. */
  private signInFailed = new Map<string, string>();
  /** The sign-in method picked per instance. */
  private signInMethod = new Map<string, string>();
  private signingOut = new Set<string>();
  /** The sign-in terminal: kept across redraws, moved into each new detail pane. */
  private term: { terminal: Terminal; fit: FitAddon; host: HTMLElement; resize: ResizeObserver } | null = null;
  /** Screen output / completion that arrived before the flow's id returned from invoke. */
  private early: { flow: number; data: string }[] = [];
  private earlyEnd = new Map<number, { flow: number; instance: string; ok: boolean; message: string }>();
  private closePop: (() => void) | null = null;
  private closeDialog: (() => void) | null = null;
  private unlisten: UnlistenFn[] = [];
  private readonly changed: () => void;

  constructor(changed: () => void) {
    this.changed = changed;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      window.clearInterval(this.timer);
      this.timer = 0;
    }
    for (const stop of this.unlisten) stop();
    this.unlisten = [];
    if (this.signIn?.flow) void api.bridgeAuthCancel(this.signIn.flow).catch(() => {});
    this.signIn = null;
    this.early = [];
    this.earlyEnd.clear();
    this.closePop?.();
    this.closeDialog?.();
    this.closeTerminal();
  }

  async mount(container: HTMLElement): Promise<void> {
    const root = document.createElement("div");
    root.className = "bridge-providers";
    container.appendChild(root);
    this.root = root;
    this.draw();
    this.drivers = await api.bridgeDrivers().catch(() => []);
    if (this.disposed || !root.isConnected) return;
    await this.check(false);
    if (this.disposed || !root.isConnected) return;
    this.unlisten.push(
      await listen<{ flow: number; data: string }>("bridge-auth-data", (event) => this.authData(event.payload)),
      await listen<{ flow: number; instance: string; ok: boolean; message: string }>("bridge-auth-end", (event) =>
        void this.authEnd(event.payload)
      )
    );
    if (this.disposed || !root.isConnected) {
      this.dispose();
      return;
    }
    // Manual refresh only — periodic background probing can trip provider rate limits and anti-automation checks.
  }

  private driverOf(id: string): BridgeDriver | undefined {
    return this.drivers.find((driver) => driver.id === id);
  }

  private async check(refresh: boolean) {
    const seq = ++this.checkSeq;
    this.checking = true;
    this.checkStartedMs = Date.now();
    this.draw();
    try {
      const fresh = await api.bridgeProviders(refresh, false);
      if (this.disposed || seq !== this.checkSeq) return;
      this.list = fresh;
      this.loaded = true;
      if (this.note.startsWith("Could not check")) this.note = "";
    } catch (error) {
      if (this.disposed || seq !== this.checkSeq) return;
      this.note = `Could not check the providers: ${String(error)}`;
    }
    if (seq !== this.checkSeq) return;
    this.checking = false;
    if (!this.list.some((item) => item.instance.id === this.picked)) this.picked = this.list[0]?.instance.id ?? null;
    this.draw();
  }

  /** Save every instance, then check them again. */
  private async save(next: ProviderInstance[], recheck = true, rollback?: () => void) {
    const clean = next.map((inst) => ({
      ...inst,
      environment: inst.environment.filter((env) => env.name.trim().length > 0)
    }));
    ++this.checkSeq;
    try {
      await api.bridgeSaveProviders(clean);
      this.note = "";
      this.changed();
    } catch (error) {
      rollback?.();
      this.note = `Could not save: ${String(error)}`;
      this.draw();
      return;
    }
    if (this.disposed) return;
    if (recheck) await this.check(false);
    else this.draw();
  }

  private instances(): ProviderInstance[] {
    return this.list.map((item) => item.instance);
  }

  private update(id: string, patch: Partial<ProviderInstance>, recheck = true) {
    const row = this.list.find((item) => item.instance.id === id);
    const prevInstance = row ? { ...row.instance } : null;
    const prevName = row?.name;
    if (row) {
      row.instance = { ...row.instance, ...patch };
      if ("displayName" in patch) {
        const driver = this.driverOf(row.instance.driver);
        row.name = row.instance.displayName.trim() || driver?.name || row.instance.id;
      }
    }
    const rollback = row && prevInstance && prevName !== undefined
      ? () => {
          row.instance = prevInstance;
          row.name = prevName;
        }
      : undefined;
    void this.save(this.instances(), recheck, rollback);
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  private draw() {
    const root = this.root;
    if (!root?.isConnected) return;
    const detailScroll = root.querySelector(".bp-detail")?.scrollTop ?? 0;
    const focused = document.activeElement instanceof HTMLInputElement ? document.activeElement.dataset["field"] : undefined;
    const termFocused = Boolean(this.term?.host.contains(document.activeElement));
    root.textContent = "";

    const head = document.createElement("div");
    head.className = "bp-head";
    const title = document.createElement("h2");
    title.className = "bp-title";
    title.textContent = "Providers";
    const add = this.iconButton("plus", "Add provider", () => this.openAddDialog());
    add.disabled = !this.loaded || !this.drivers.length;
    const spacer = document.createElement("span");
    spacer.className = "bp-spacer";
    head.append(title, add, spacer, this.updateAllButton(), this.refreshButton());
    root.appendChild(head);

    if (this.note) {
      const note = document.createElement("p");
      note.className = "bp-note";
      note.setAttribute("role", "status");
      note.textContent = this.note;
      root.appendChild(note);
    }

    const panes = document.createElement("div");
    panes.className = "bp-panes";
    panes.append(this.drawList(), this.drawDetail());
    root.appendChild(panes);

    const detail = root.querySelector(".bp-detail");
    if (detail) detail.scrollTop = detailScroll;
    if (focused) (root.querySelector(`input[data-field="${focused}"]`) as HTMLInputElement | null)?.focus();
    if (termFocused) this.term?.terminal.focus();
  }

  private iconButton(name: string, label: string, onClick: (event: MouseEvent) => void, size = 15): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bp-icon";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.appendChild(icon(name, size));
    button.addEventListener("click", onClick);
    return button;
  }

  private textButton(label: string, className = "bp-link"): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    return button;
  }

  /** Providers that can be updated now: enabled, behind, one per update command. */
  private updatable(): ProviderStatus[] {
    const seen = new Set<string>();
    return this.list.filter((item) => {
      if (!item.instance.enabled || !item.latest || !item.updateCommand || seen.has(item.updateCommand)) return false;
      seen.add(item.updateCommand);
      return true;
    });
  }

  private updateAllButton(): HTMLButtonElement {
    const ready = this.updatable();
    const busy = this.updating.size > 0;
    const button = this.textButton(busy ? "Updating..." : "Update all");
    button.disabled = busy || this.checking || !ready.length;
    button.title = ready.length ? `This PC: ${ready.map((item) => item.name).join(", ")}` : "Every provider is up to date.";
    button.addEventListener("click", () => void this.updateAll());
    return button;
  }

  /**
   * What a check is doing, one step at a time, each step's words rising in
   * turn. The providers are checked side by side, so the steps take turns
   * while the check runs rather than ticking off; every line shown at once
   * reads the same step (timed from the check's start).
   */
  private paintChecking(line: HTMLElement) {
    line.classList.add("bp-checking");
    line.setAttribute("aria-live", "polite");
    let shown = -1;
    const paint = () => {
      if (!line.isConnected && shown >= 0) {
        window.clearInterval(timer);
        return;
      }
      const step = Math.floor((Date.now() - this.checkStartedMs) / CHECK_STEP_MS) % CHECK_STEPS.length;
      if (step === shown) return;
      shown = step;
      line.replaceChildren(
        ...CHECK_STEPS[step].split(" ").map((word, index, words) => {
          const span = document.createElement("span");
          span.className = "bp-checking-word";
          span.style.setProperty("--i", String(index));
          span.textContent = index < words.length - 1 ? `${word} ` : word;
          return span;
        }),
        Object.assign(document.createElement("span"), { className: "bp-checking-dots", textContent: "..." })
      );
    };
    const timer = window.setInterval(paint, 200);
    paint();
  }

  private refreshButton(): HTMLButtonElement {
    const newest = Math.max(0, ...this.list.map((item) => item.checkedAt));
    const button = this.textButton("");
    button.classList.add("bp-refresh");
    button.classList.toggle("spinning", this.checking);
    button.append(
      icon("refresh", 13),
      document.createTextNode(this.checking ? "Checking..." : newest ? `Checked ${checkedAgo(newest)}` : "Check now")
    );
    button.title = "Refresh provider status";
    button.disabled = this.checking;
    button.addEventListener("click", () => void this.check(true));
    return button;
  }

  private mark(instance: ProviderInstance, size: number): HTMLElement {
    const mark = bridgeMark(instance.driver, size);
    mark.classList.add("bp-mark");
    if (instance.accentColor) mark.style.setProperty("--bp-accent", instance.accentColor);
    mark.classList.toggle("tinted", Boolean(instance.accentColor));
    return mark;
  }

  private drawList(): HTMLElement {
    const list = document.createElement("div");
    list.className = "bp-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Providers");
    if (!this.list.length) {
      const empty = document.createElement("p");
      empty.className = "bp-empty";
      if (this.checking) this.paintChecking(empty);
      else empty.textContent = "No provider set up yet.";
      list.appendChild(empty);
    }
    for (const item of this.list) list.appendChild(this.row(item));
    const add = document.createElement("button");
    add.type = "button";
    add.className = "bp-add";
    add.disabled = !this.loaded || !this.drivers.length;
    add.append(icon("plus", 15), document.createTextNode("Add provider"));
    add.addEventListener("click", () => this.openAddDialog());
    list.appendChild(add);
    return list;
  }

  private row(item: ProviderStatus): HTMLElement {
    const instance = item.instance;
    const row = document.createElement("div");
    row.className = "bp-row";
    const on = instance.id === this.picked;
    row.classList.toggle("active", on);
    row.classList.toggle("off", !instance.enabled);
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(on));
    row.tabIndex = 0;

    const text = document.createElement("div");
    text.className = "bp-row-text";
    const top = document.createElement("div");
    top.className = "bp-row-top";
    const name = document.createElement("span");
    name.className = "bp-row-name";
    name.textContent = item.name;
    name.title = item.name;
    top.appendChild(name);
    if (item.version) {
      const version = document.createElement("span");
      version.className = "bp-version";
      version.textContent = shownVersion(item.version);
      top.appendChild(version);
    }
    if (item.latest && instance.enabled) top.appendChild(this.updateArrow(item));
    const progress = this.updating.get(instance.id);
    const link = connection(item);
    const line = document.createElement("div");
    line.className = `bp-row-line ${link.state}`;
    line.title = providerLine(item);
    const dot = document.createElement("span");
    dot.className = "bp-dot";
    dot.setAttribute("aria-hidden", "true");
    const words = document.createElement("span");
    words.textContent = progress ? `Updating · ${progress}` : link.text;
    line.append(dot, words);
    text.append(top, line);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "bp-switch";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", String(instance.enabled));
    toggle.setAttribute("aria-label", `Enable ${item.name}`);
    toggle.title = `Enable ${item.name}`;
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      this.update(instance.id, { enabled: !instance.enabled });
    });

    row.append(this.mark(instance, 18), text, toggle);
    const pick = () => {
      this.picked = instance.id;
      this.draw();
    };
    row.addEventListener("click", pick);
    row.addEventListener("keydown", (event) => {
      if (event.target !== row) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        pick();
      }
    });
    return row;
  }

  /** The circle-arrow next to a version when a newer one is out, with its popover. */
  private updateArrow(item: ProviderStatus): HTMLButtonElement {
    const button = this.iconButton(
      "arrowUp",
      "Update available",
      (event) => {
        event.stopPropagation();
        this.openUpdatePopover(item, event.currentTarget as HTMLElement);
      },
      11
    );
    button.classList.add("bp-arrow");
    return button;
  }

  private openUpdatePopover(item: ProviderStatus, anchor: HTMLElement) {
    const pop = this.popover(anchor, "bp-update-pop");
    const title = document.createElement("div");
    title.className = "bp-pop-title";
    title.textContent = "Update available";
    const lead = document.createElement("p");
    lead.className = "bp-pop-text";
    lead.textContent = `Update available: install ${shownVersion(item.latest)}.`;
    const now = this.textButton("Update now", "bp-button primary");
    now.addEventListener("click", () => {
      pop.close();
      void this.updateOne(item);
    });
    pop.node.append(title, lead, now);
    if (item.updateCommand) pop.node.append(...this.manualCommand(item));
  }

  /** "or, update manually using" and the command with a copy button. */
  private manualCommand(item: ProviderStatus): HTMLElement[] {
    const or = document.createElement("p");
    or.className = "bp-pop-text muted";
    or.textContent = "or, update manually using";
    const line = document.createElement("div");
    line.className = "bp-command";
    const code = document.createElement("code");
    code.textContent = item.updateCommand ?? "";
    const copy = this.iconButton(
      "copy",
      "Copy command",
      () => {
        void navigator.clipboard.writeText(item.updateCommand ?? "").then(() => {
          this.note = `${item.name} update command copied. Run it in a terminal when you are ready to update.`;
          this.draw();
        });
      },
      13
    );
    line.append(code, copy);
    return [or, line];
  }

  /** A small floating panel under `anchor` that closes on a click outside or Escape. */
  private popover(anchor: HTMLElement, className: string): { node: HTMLElement; close: () => void } {
    this.closePop?.();
    const node = document.createElement("div");
    node.className = `bp-pop ${className}`;
    node.setAttribute("role", "dialog");
    const close = () => {
      node.remove();
      document.removeEventListener("mousedown", outside, true);
      document.removeEventListener("keydown", escape, true);
      if (this.closePop === close) this.closePop = null;
    };
    const outside = (event: MouseEvent) => {
      if (!node.contains(event.target as Node) && !anchor.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    const position = () => {
      if (!node.isConnected) return;
      const rect = anchor.getBoundingClientRect();
      node.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - node.offsetWidth - 8))}px`;
      const below = rect.bottom + 6;
      node.style.top = `${below + node.offsetHeight > innerHeight - 8 ? Math.max(8, rect.top - node.offsetHeight - 6) : below}px`;
    };
    this.closePop = close;
    document.body.appendChild(node);
    position();
    queueMicrotask(position);
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", escape, true);
    return { node, close };
  }

  private drawDetail(): HTMLElement {
    const pane = document.createElement("div");
    pane.className = "bp-detail";
    const item = this.list.find((row) => row.instance.id === this.picked);
    if (!item) {
      const empty = document.createElement("p");
      empty.className = "bp-empty";
      if (this.checking) this.paintChecking(empty);
      else empty.textContent = "Pick a provider on the left.";
      pane.appendChild(empty);
      return pane;
    }
    const instance = item.instance;
    const driver = this.driverOf(instance.driver);
    const isDefault = instance.id === instance.driver;

    const head = document.createElement("div");
    head.className = "bp-detail-head";
    const name = document.createElement("h3");
    name.textContent = item.name;
    const version = document.createElement("span");
    version.className = "bp-version";
    version.textContent = shownVersion(item.version);
    head.append(this.mark(instance, 20), name, version);
    if (item.latest && instance.enabled) head.appendChild(this.updateArrow(item));
    if (!isDefault) {
      const remove = this.iconButton(
        "trash",
        `Delete instance ${instance.id}`,
        () => {
          if (!confirm(`Remove the ${item.name} provider instance?`)) return;
          if (this.signIn?.instance === instance.id) {
            if (this.signIn.flow) void api.bridgeAuthCancel(this.signIn.flow).catch(() => {});
            this.signIn = null;
            this.closeTerminal();
          }
          const prevList = [...this.list];
          const prevPicked = this.picked;
          this.list = this.list.filter((row) => row.instance.id !== instance.id);
          this.picked = this.list[0]?.instance.id ?? null;
          void this.save(this.instances(), false, () => {
            this.list = prevList;
            this.picked = prevPicked;
          });
        },
        14
      );
      remove.classList.add("danger");
      head.appendChild(remove);
    }
    pane.appendChild(head);

    pane.appendChild(this.statusRow(item));
    pane.appendChild(this.displayNameRow(item));
    pane.appendChild(this.section("Setup"));
    pane.appendChild(this.environmentRow(item));
    pane.appendChild(this.accountRow(item));
    if (this.signIn?.instance === instance.id && this.signIn.kind === "terminal" && this.term) pane.appendChild(this.term.host);

    if (driver) {
      pane.appendChild(this.section("Runtime"));
      for (const field of runtimeFields(driver)) {
        const row = this.textRow(field, instance);
        if (field.key === "binaryPath" && item.program) row.querySelector("input")!.title = `Now runs: ${item.program}`;
        pane.appendChild(row);
      }
    }

    pane.appendChild(this.environment(item));

    if (isDefault && this.differsFromDefault(instance)) {
      const actions = document.createElement("div");
      actions.className = "bp-actions";
      const reset = this.textButton("Reset to default", "bp-button");
      reset.title = `Reset ${item.name} provider settings to default`;
      reset.addEventListener("click", () => {
        if (!confirm(`Reset the ${item.name} provider to its defaults?`)) return;
        const fresh = newInstance(instance.driver, []);
        this.update(instance.id, { ...fresh, id: instance.id, enabled: instance.enabled });
      });
      actions.appendChild(reset);
      pane.appendChild(actions);
    }
    return pane;
  }

  private differsFromDefault(instance: ProviderInstance): boolean {
    const fresh = newInstance(instance.driver, []);
    return (
      instance.displayName !== fresh.displayName ||
      instance.accentColor !== fresh.accentColor ||
      instance.binaryPath !== fresh.binaryPath ||
      instance.homePath !== fresh.homePath ||
      instance.autoCompactWindow !== fresh.autoCompactWindow ||
      instance.launchArgs !== fresh.launchArgs ||
      instance.environment.length > 0
    );
  }

  private section(title: string, description = ""): HTMLElement {
    const head = document.createElement("div");
    head.className = "bp-section";
    const name = document.createElement("h4");
    name.textContent = title;
    head.appendChild(name);
    if (description) {
      const note = document.createElement("p");
      note.textContent = description;
      head.appendChild(note);
    }
    return head;
  }

  private field(title: string, description: string): { row: HTMLElement; side: HTMLElement; note: HTMLElement } {
    const row = document.createElement("div");
    row.className = "bp-field";
    const text = document.createElement("div");
    text.className = "bp-field-text";
    const name = document.createElement("div");
    name.className = "bp-field-title";
    name.textContent = title;
    const note = document.createElement("div");
    note.className = "bp-field-note";
    note.textContent = description;
    text.append(name, note);
    const side = document.createElement("div");
    side.className = "bp-field-side";
    row.append(text, side);
    return { row, side, note };
  }

  /** Status: who it is signed in as (the email hidden until clicked), and what needs doing. */
  private statusRow(item: ProviderStatus): HTMLElement {
    const { row, note } = this.field("Status", "");
    row.classList.add("stacked");
    note.classList.add(item.status);
    const progress = this.updating.get(item.instance.id);
    if (progress) {
      note.textContent = `Updating · ${progress}`;
    } else if (item.email && item.auth.status === "authenticated") {
      note.append("Authenticated as ");
      const email = document.createElement("button");
      email.type = "button";
      email.className = "bp-email";
      const shown = this.revealed.has(item.instance.id);
      email.classList.toggle("hidden", !shown);
      email.textContent = item.email;
      email.title = shown ? "Hide email" : "Show email";
      email.addEventListener("click", () => {
        if (shown) this.revealed.delete(item.instance.id);
        else this.revealed.add(item.instance.id);
        this.draw();
      });
      note.append(email);
      if (item.auth.label) note.append(` · ${item.auth.label}`);
    } else {
      note.textContent = providerLine(item);
    }
    if (item.message) {
      const message = document.createElement("p");
      message.className = `bp-message ${item.status}`;
      message.textContent = item.message;
      row.appendChild(message);
    }
    return row;
  }

  /** Display name, with the accent colour button beside it. */
  private displayNameRow(item: ProviderStatus): HTMLElement {
    const instance = item.instance;
    const driver = this.driverOf(instance.driver);
    const { row, side } = this.field("Display name", "");
    const accent = document.createElement("button");
    accent.type = "button";
    accent.className = "bp-accent";
    const label = instance.accentColor ? "Change accent color" : `Add accent color for ${item.name}`;
    accent.title = label;
    accent.setAttribute("aria-label", label);
    if (instance.accentColor) {
      accent.style.setProperty("--bp-accent", instance.accentColor);
      accent.classList.add("set");
    } else {
      accent.appendChild(icon("plus", 14));
    }
    accent.addEventListener("click", () => this.openAccentPopover(instance, accent));
    const input = this.input(instance.displayName, driver?.name ?? "Instance label", `${instance.id}:displayName`, (value) =>
      this.update(instance.id, { displayName: value }, false)
    );
    input.setAttribute("aria-label", "Display name");
    side.append(accent, input);
    return row;
  }

  private openAccentPopover(instance: ProviderInstance, anchor: HTMLElement) {
    const pop = this.popover(anchor, "bp-accent-pop");
    const grid = document.createElement("div");
    grid.className = "bp-swatches";
    for (const color of ACCENTS) {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "bp-swatch";
      swatch.style.background = color;
      swatch.title = color;
      swatch.setAttribute("aria-label", color);
      swatch.classList.toggle("on", color === instance.accentColor);
      swatch.addEventListener("click", () => {
        pop.close();
        this.update(instance.id, { accentColor: color }, false);
      });
      grid.appendChild(swatch);
    }
    const hex = document.createElement("input");
    hex.className = "bp-input mono";
    hex.placeholder = "#2563eb";
    hex.value = instance.accentColor;
    hex.setAttribute("aria-label", "Custom hex accent color");
    hex.spellcheck = false;
    const actions = document.createElement("div");
    actions.className = "bp-pop-actions";
    const addColor = this.textButton("Add color", "bp-button primary");
    addColor.addEventListener("click", () => {
      const value = hex.value.trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(value)) {
        hex.classList.add("invalid");
        return;
      }
      pop.close();
      this.update(instance.id, { accentColor: value.toLowerCase() }, false);
    });
    const clear = this.textButton("Clear color", "bp-button");
    clear.disabled = !instance.accentColor;
    clear.addEventListener("click", () => {
      pop.close();
      this.update(instance.id, { accentColor: "" }, false);
    });
    actions.append(clear, addColor);
    pop.node.append(grid, hex, actions);
    hex.focus();
  }

  /** A text input that saves when it loses focus or Enter is pressed. */
  private input(
    value: string,
    placeholder: string,
    key: string,
    save: (value: string) => void,
    check?: (value: string) => string,
    note?: HTMLElement
  ): HTMLInputElement {
    const input = document.createElement("input");
    input.className = "bp-input";
    input.value = value;
    input.placeholder = placeholder;
    input.spellcheck = false;
    input.dataset["field"] = key;
    let saved = value;
    const original = note?.textContent ?? "";
    const commit = () => {
      const next = input.value.trim();
      if (next === saved) return;
      const problem = check?.(next) ?? "";
      input.classList.toggle("invalid", Boolean(problem));
      if (note) {
        note.textContent = problem || original;
        note.classList.toggle("error", Boolean(problem));
      }
      if (problem) return;
      saved = next;
      save(next);
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commit();
      } else if (event.key === "Escape") {
        input.value = saved;
        input.blur();
      }
    });
    return input;
  }

  private textRow(field: Field, instance: ProviderInstance): HTMLElement {
    const { row, side, note } = this.field(field.title, field.description);
    const input = this.input(
      instance[field.key],
      field.placeholder,
      `${instance.id}:${field.key}`,
      (value) => this.update(instance.id, { [field.key]: value }),
      field.check,
      note
    );
    input.setAttribute("aria-label", field.title);
    side.appendChild(input);
    return row;
  }

  /** Environment: the PC this provider runs on. */
  private environmentRow(item: ProviderStatus): HTMLElement {
    const { row, side } = this.field("Environment", "Device that runs this provider.");
    const value = document.createElement("span");
    value.className = "bp-value";
    value.textContent = item.device;
    side.appendChild(value);
    return row;
  }

  /** Account: signed in or not, with Sign in / Change account / Sign out, after T3 Code. */
  private accountRow(item: ProviderStatus): HTMLElement {
    const instance = item.instance;
    const busy = this.signIn?.instance === instance.id;
    const signedIn = item.auth.status === "authenticated";
    const failed = this.signInFailed.get(instance.id);
    const { row, side, note } = this.field("Account", "");
    row.classList.add("actions-below");
    if (busy) {
      note.textContent =
        this.signIn?.kind === "terminal" ? "Complete sign-in in the terminal below." : "Finish signing in in your browser.";
    } else if (this.signingOut.has(instance.id)) {
      note.textContent = "Signing out...";
    } else if (signedIn && item.email) {
      note.append("Signed in as ");
      const email = document.createElement("button");
      email.type = "button";
      email.className = "bp-email";
      const shown = this.revealed.has(instance.id);
      email.classList.toggle("hidden", !shown);
      email.textContent = item.email;
      email.title = shown ? "Click to hide email" : "Click to reveal email";
      email.addEventListener("click", () => {
        if (shown) this.revealed.delete(instance.id);
        else this.revealed.add(instance.id);
        this.draw();
      });
      note.append(email);
    } else if (signedIn) {
      note.textContent = "Signed in.";
    } else if (!item.installed) {
      note.textContent =
        instance.driver === "deepseek"
          ? "DeepSeek runs through OpenCode. Install OpenCode first, then sign in with your DeepSeek API key."
          : "Install it first, then sign in using the provider's own app or terminal.";
    } else if (instance.driver === "deepseek") {
      note.textContent =
        "Click Sign in and paste your API key from platform.deepseek.com. DeepSeek charges each message to the credit you add there.";
    } else if (instance.driver === "claude") {
      // Anthropic allows Claude.ai sign-in only in its own flow, so it stays
      // in Claude Code's own terminal command (as T3 Code does it).
      const command = document.createElement("code");
      command.textContent = "claude auth login";
      const home = instance.homePath.trim();
      note.append(
        "Run ",
        command,
        ` in a terminal on this PC${home ? ` with CLAUDE_CONFIG_DIR set to ${home}` : ""}, then check again. Or add ANTHROPIC_API_KEY under Environment variables.`
      );
    } else if (SINGLE_INSTANCE.has(instance.driver)) {
      note.textContent = `Open ${item.name} directly on this PC and sign in with your own Google account, then click Refresh.`;
    } else if (instance.driver === "pi") {
      note.textContent = "Add your provider's API key under Environment variables, for example OPENAI_API_KEY.";
    } else if (THIRD_PARTY.has(instance.driver)) {
      note.textContent = `Sign in outside this app in ${item.name}'s own terminal setup using an API key or its own account, then check again.`;
    } else if (!item.signIn.length) {
      note.textContent = "No in-app sign-in advertised. Follow the provider's docs to finish setup.";
    } else {
      note.textContent = `Sign in on ${item.device}.`;
    }

    const blockInApp = BLOCKED_IN_APP_AUTH.has(instance.driver);
    const methods = blockInApp ? [] : item.signIn;
    const picked = methods.find((method) => method.id === this.signInMethod.get(instance.id)) ?? methods[0];
    if (methods.length > 1 && !busy) {
      const select = document.createElement("select");
      select.className = "bp-select";
      select.setAttribute("aria-label", "Sign-in method");
      select.title = picked?.description ?? "";
      for (const method of methods) {
        const option = document.createElement("option");
        option.value = method.id;
        option.textContent = method.name;
        option.title = method.description;
        option.selected = method.id === picked?.id;
        select.appendChild(option);
      }
      select.addEventListener("change", () => {
        this.signInMethod.set(instance.id, select.value);
        this.draw();
      });
      side.appendChild(select);
    }
    if (busy) {
      const cancel = this.textButton("Cancel", "bp-button");
      cancel.setAttribute("aria-label", "Cancel sign-in");
      cancel.disabled = !this.signIn?.flow;
      cancel.addEventListener("click", () => {
        if (this.signIn?.flow) void api.bridgeAuthCancel(this.signIn.flow);
      });
      side.appendChild(cancel);
    } else if (methods.length && picked) {
      const start = this.textButton(signedIn ? "Change account" : failed ? "Retry sign-in" : "Sign in", "bp-button");
      start.disabled = Boolean(this.signIn) || !instance.enabled || !item.installed || this.signingOut.has(instance.id);
      start.title = picked.description;
      start.addEventListener("click", () => void this.startSignIn(item, picked));
      side.appendChild(start);
    }
    if (signedIn && item.canSignOut && !busy && !blockInApp) {
      const out = this.textButton("Sign out", "bp-link");
      out.disabled = this.signingOut.has(instance.id) || Boolean(this.signIn);
      out.addEventListener("click", () => void this.signOut(item));
      side.appendChild(out);
    }
    if (failed && !busy) {
      const message = document.createElement("p");
      message.className = "bp-message error";
      message.textContent = failed;
      row.appendChild(message);
    }
    if (THIRD_PARTY.has(instance.driver)) {
      const message = document.createElement("p");
      message.className = "bp-message warning";
      message.textContent =
        "Sign in outside this app with an API key or this tool's own account only. Logging into a Claude, ChatGPT / Codex, or Google (Gemini, Antigravity) subscription through a third-party tool or proxy breaks those companies' terms and can get the account banned. Use Claude Code, Codex, or Antigravity directly instead.";
      row.appendChild(message);
    }
    if (instance.driver === "claude" && signedIn) {
      const home = instance.homePath.trim();
      const message = document.createElement("p");
      message.className = "bp-message";
      message.textContent = `To switch accounts, run claude auth login${home ? ` with CLAUDE_CONFIG_DIR set to ${home}` : ""} in a terminal on this PC.`;
      row.appendChild(message);
    }
    if (SINGLE_INSTANCE.has(instance.driver)) {
      // Google's limits for personal accounts on Antigravity / Gemini CLI.
      const message = document.createElement("p");
      message.className = "bp-message";
      message.textContent =
        "Single account only: Google allows this only in chats you type yourself (no automatic runs, no Compare, no remote runs, and no switching or stacking accounts to get more usage).";
      row.appendChild(message);
    }
    return row;
  }

  private async startSignIn(item: ProviderStatus, method: SignInMethod) {
    const id = item.instance.id;
    this.signInFailed.delete(id);
    this.signIn = { instance: id, flow: 0, kind: method.kind };
    if (method.kind === "terminal") this.openTerminal();
    this.draw();
    const term = this.term;
    if (term) term.fit.fit();
    try {
      const started = await api.bridgeSignIn(id, method.id, term?.terminal.cols ?? 80, term?.terminal.rows ?? 24);
      if (this.disposed || this.signIn?.instance !== id) {
        if (started.flow) void api.bridgeAuthCancel(started.flow).catch(() => {});
        return;
      }
      this.signIn.flow = started.flow;
      for (const chunk of this.early.filter((entry) => entry.flow === started.flow)) this.term?.terminal.write(chunk.data);
      this.early = [];
      const earlyEnd = this.earlyEnd.get(started.flow);
      if (earlyEnd) {
        this.earlyEnd.delete(started.flow);
        await this.authEnd(earlyEnd);
        return;
      }
    } catch (error) {
      this.signIn = null;
      this.closeTerminal();
      this.signInFailed.set(id, String(error));
    }
    this.draw();
  }

  /** The sign-in terminal, after the app's own CLI terminal (xterm, same colours). */
  private openTerminal() {
    this.closeTerminal();
    const host = document.createElement("div");
    host.className = "bp-term";
    host.setAttribute("aria-label", "Provider sign-in terminal");
    const styles = getComputedStyle(document.documentElement);
    const terminal = new Terminal({
      fontFamily: styles.getPropertyValue("--font-code") || "Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 2000,
      theme: { background: "#0c0c0e", foreground: "#e6e6e6", cursor: styles.getPropertyValue("--accent") || "#0f9d76" }
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    terminal.onData((data) => {
      if (this.signIn?.flow) void api.bridgeAuthInput(this.signIn.flow, data).catch(() => undefined);
    });
    let last = "";
    const resize = new ResizeObserver(() => {
      if (!host.isConnected || !host.clientWidth) return;
      fit.fit();
      const size = `${terminal.cols}x${terminal.rows}`;
      if (size === last || !this.signIn?.flow) return;
      last = size;
      void api.bridgeAuthResize(this.signIn.flow, terminal.cols, terminal.rows).catch(() => undefined);
    });
    resize.observe(host);
    this.term = { terminal, fit, host, resize };
  }

  private closeTerminal() {
    this.term?.resize.disconnect();
    this.term?.terminal.dispose();
    this.term?.host.remove();
    this.term = null;
  }

  private authData(payload: { flow: number; data: string }) {
    if (!this.signIn || this.signIn.kind !== "terminal") return;
    if (this.signIn.flow === payload.flow) this.term?.terminal.write(payload.data);
    else if (!this.signIn.flow) this.early.push(payload);
  }

  private async authEnd(payload: { flow: number; instance: string; ok: boolean; message: string }) {
    if (this.signIn && this.signIn.flow === 0) {
      this.earlyEnd.set(payload.flow, payload);
      return;
    }
    if (this.signIn?.flow !== payload.flow) return;
    this.signIn = null;
    this.closeTerminal();
    if (payload.ok) {
      this.signInFailed.delete(payload.instance);
      this.note = "Signed in. New chats use this account.";
    } else {
      this.signInFailed.set(payload.instance, payload.message);
    }
    await this.check(false);
  }

  private async signOut(item: ProviderStatus) {
    const id = item.instance.id;
    if (!confirm(`Sign out of ${item.name} on ${item.device}? This stops running chats that share this sign-in. Chat history is kept.`)) return;
    this.signingOut.add(id);
    this.draw();
    try {
      await api.bridgeSignOut(id);
      this.note = `Signed out of ${item.name}.`;
      this.signInFailed.delete(id);
    } catch (error) {
      this.signInFailed.set(id, String(error));
    }
    this.signingOut.delete(id);
    await this.check(false);
  }

  /** Environment: the variables set for this provider's agent. */
  private environment(item: ProviderStatus): HTMLElement {
    const instance = item.instance;
    const box = document.createElement("div");
    box.className = "bp-env";
    box.appendChild(this.section("Environment", "API keys, base URLs, and other per-instance CLI settings."));
    const saveVars = (vars: EnvVar[]) => this.update(instance.id, { environment: vars });
    instance.environment.forEach((variable, index) => {
      const hasSavedSecret = variable.sensitive && variable.value === SECRET_PLACEHOLDER;
      const row = document.createElement("div");
      row.className = "bp-env-row";
      const name = this.input(
        variable.name,
        "VARIABLE_NAME",
        `${instance.id}:env:${index}:name`,
        (value) => {
          const renamedSecret = hasSavedSecret && value !== variable.name;
          if (renamedSecret) {
            this.note = `Secret cleared for renamed variable ${value} — enter its value to save in keyring.`;
          }
          saveVars(
            instance.environment.map((entry, at) =>
              at === index ? { ...entry, name: value, value: renamedSecret ? "" : entry.value } : entry
            )
          );
        },
        (value) => (validEnvName(value) ? "" : "Letters, digits and _ only, not starting with a digit.")
      );
      name.classList.add("mono");
      name.setAttribute("aria-label", "Variable name");
      const value = this.input(
        hasSavedSecret ? "" : variable.value,
        hasSavedSecret ? "Saved in keyring (type to replace)" : variable.sensitive ? "Value (hidden once saved)" : "Value",
        `${instance.id}:env:${index}:value`,
        (next) => {
          if (hasSavedSecret && next === "") return;
          saveVars(instance.environment.map((entry, at) => (at === index ? { ...entry, value: next } : entry)));
        }
      );
      if (variable.sensitive) value.type = "password";
      value.setAttribute("aria-label", `${variable.name || "Variable"} value`);
      const lock = this.iconButton(
        variable.sensitive ? "shieldCheck" : "shield",
        variable.sensitive ? "Sensitive, stored separately" : "Plain text",
        () =>
          saveVars(
            instance.environment.map((entry, at) =>
              at === index
                ? { ...entry, sensitive: !entry.sensitive, value: entry.value === SECRET_PLACEHOLDER ? "" : entry.value }
                : entry
            )
          ),
        14
      );
      lock.classList.toggle("on", variable.sensitive);
      const remove = this.iconButton(
        "x",
        `Remove ${variable.name || "variable"}`,
        () => saveVars(instance.environment.filter((_, at) => at !== index)),
        14
      );
      row.append(name, value, lock, remove);
      box.appendChild(row);
    });
    const add = this.textButton("", "bp-button");
    add.append(icon("plus", 13), document.createTextNode("Add variable"));
    add.addEventListener("click", () => {
      const row = this.list.find((entry) => entry.instance.id === instance.id);
      if (!row) return;
      // Keep only one local unnamed draft row at a time until named.
      if (!row.instance.environment.some((entry) => !entry.name.trim())) {
        row.instance = { ...row.instance, environment: [...row.instance.environment, { name: "", value: "", sensitive: false }] };
        this.draw();
      }
      const last = row.instance.environment.length - 1;
      (this.root?.querySelector(`input[data-field="${instance.id}:env:${last}:name"]`) as HTMLInputElement | null)?.focus();
    });
    const note = document.createElement("p");
    note.className = "bp-env-note";
    note.textContent = "Sensitive values are stored separately and never returned to the app.";
    box.append(add, note);
    return box;
  }

  // ── Add provider ──────────────────────────────────────────────────────────

  private openAddDialog() {
    if (!this.loaded || !this.drivers.length) return;
    this.closeDialog?.();
    const backdrop = document.createElement("div");
    backdrop.className = "bp-dialog-backdrop";
    const dialog = document.createElement("div");
    dialog.className = "bp-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Add provider");
    backdrop.appendChild(dialog);
    const close = () => {
      backdrop.remove();
      document.removeEventListener("keydown", escape, true);
      if (this.closeDialog === close) this.closeDialog = null;
    };
    this.closeDialog = close;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    backdrop.addEventListener("mousedown", (event) => {
      if (event.target === backdrop) close();
    });
    document.addEventListener("keydown", escape, true);
    document.body.appendChild(backdrop);

    const taken = this.instances().map((item) => item.id);
    const activeDrivers = new Set(this.instances().map((item) => item.driver));
    const grid = (drivers: BridgeDriver[]) => {
      const box = document.createElement("div");
      box.className = "bp-driver-grid";
      for (const driver of drivers) {
        const blockedDuplicate = SINGLE_INSTANCE.has(driver.id) && activeDrivers.has(driver.id);
        const card = document.createElement("button");
        card.type = "button";
        card.className = "bp-driver";
        card.disabled = blockedDuplicate;
        if (blockedDuplicate) {
          card.title = `${driver.name} allows only one account per PC.`;
        }
        const name = document.createElement("span");
        name.textContent = blockedDuplicate ? `${driver.name} (1 max)` : driver.name;
        card.append(bridgeMark(driver.id, 22), name);
        card.addEventListener("click", () => {
          if (!blockedDuplicate) identity(driver);
        });
        box.appendChild(card);
      }
      return box;
    };
    const pickProvider = () => {
      dialog.textContent = "";
      dialog.appendChild(this.dialogHead("Add provider", "Choose the coding agent to add.", close));
      dialog.appendChild(grid(this.drivers.filter((driver) => driver.featured)));
      const more = this.drivers.filter((driver) => !driver.featured);
      if (more.length) {
        const label = document.createElement("div");
        label.className = "bp-dialog-label";
        label.textContent = "More providers";
        dialog.append(label, grid(more));
      }
      (dialog.querySelector(".bp-driver") as HTMLButtonElement | null)?.focus();
    };

    const identity = (driver: BridgeDriver) => {
      dialog.textContent = "";
      dialog.appendChild(this.dialogHead(driver.name, "Name this provider. You can change everything later.", close));
      let idTouched = false;
      let accent = "";
      const labelField = this.dialogField("Label", "Shown in the provider list.");
      const label = document.createElement("input");
      label.className = "bp-input";
      label.placeholder = driver.name;
      labelField.appendChild(label);
      const idField = this.dialogField("Instance ID", "Letters, digits, '-', or '_'.");
      const id = document.createElement("input");
      id.className = "bp-input mono";
      id.spellcheck = false;
      id.value = instanceIdFor(driver.id, driver.name, "", taken);
      idField.appendChild(id);
      const accentField = this.dialogField("Accent color", "Optional marker shown in the picker.");
      const swatches = document.createElement("div");
      swatches.className = "bp-swatches";
      for (const color of ["", ...ACCENTS]) {
        const swatch = document.createElement("button");
        swatch.type = "button";
        swatch.className = "bp-swatch";
        if (color) swatch.style.background = color;
        else swatch.classList.add("none");
        swatch.title = color || "No color";
        swatch.setAttribute("aria-label", color || "No color");
        swatch.classList.toggle("on", color === accent);
        swatch.addEventListener("click", (event) => {
          event.preventDefault();
          accent = color;
          swatches.querySelectorAll(".bp-swatch").forEach((node) => node.classList.toggle("on", node === swatch));
        });
        swatches.appendChild(swatch);
      }
      accentField.appendChild(swatches);
      const problem = document.createElement("p");
      problem.className = "bp-dialog-problem";
      label.addEventListener("input", () => {
        if (!idTouched) id.value = instanceIdFor(driver.id, driver.name, label.value, taken);
      });
      id.addEventListener("input", () => {
        idTouched = true;
      });
      const actions = document.createElement("div");
      actions.className = "bp-pop-actions";
      const back = this.textButton("Back", "bp-button");
      back.addEventListener("click", pickProvider);
      const create = this.textButton("Add provider", "bp-button primary");
      create.addEventListener("click", () => {
        const value = id.value.trim();
        if (!validInstanceId(value)) {
          problem.textContent = "The instance ID must start with a letter and use only letters, digits, '-' or '_'.";
          return;
        }
        const currentTaken = this.instances().map((item) => item.id);
        if (currentTaken.some((entry) => entry.toLowerCase() === value.toLowerCase())) {
          problem.textContent = "Another provider already uses that instance ID.";
          return;
        }
        const instance = { ...newInstance(driver.id, currentTaken, label.value, driver.name), id: value, accentColor: accent };
        close();
        this.picked = value;
        void this.save([...this.instances(), instance]);
      });
      actions.append(back, create);
      dialog.append(labelField, idField, accentField, problem, actions);
      label.focus();
      label.addEventListener("keydown", (event) => {
        if (event.key === "Enter") create.click();
      });
    };

    pickProvider();
  }

  private dialogHead(title: string, lead: string, close: () => void): HTMLElement {
    const head = document.createElement("div");
    head.className = "bp-dialog-head";
    const text = document.createElement("div");
    const name = document.createElement("h3");
    name.textContent = title;
    const note = document.createElement("p");
    note.textContent = lead;
    text.append(name, note);
    head.append(text, this.iconButton("x", "Close", close));
    return head;
  }

  private dialogField(title: string, description: string): HTMLElement {
    const box = document.createElement("label");
    box.className = "bp-dialog-field";
    const name = document.createElement("span");
    name.className = "bp-field-title";
    name.textContent = title;
    const note = document.createElement("span");
    note.className = "bp-field-note";
    note.textContent = description;
    box.append(name, note);
    return box;
  }

  // ── Updates ───────────────────────────────────────────────────────────────

  private async updateOne(item: ProviderStatus, refresh = true): Promise<boolean> {
    const id = item.instance.id;
    if (this.updating.has(id)) return false;
    this.updating.set(id, `Running ${item.updateCommand ?? "the updater"}`);
    this.draw();
    let ok = false;
    try {
      await api.bridgeUpdate(id);
      ok = true;
      this.note = "Provider updated. New sessions will use the updated provider.";
    } catch (error) {
      this.note = `${item.name} update did not finish: ${String(error)}`;
    }
    this.updating.delete(id);
    if (refresh && !this.disposed) await this.check(true);
    return ok;
  }

  private async updateAll() {
    const ready = this.updatable();
    let failed = 0;
    for (const item of ready) {
      if (this.disposed) break;
      const ok = await this.updateOne(item, false);
      if (!ok) failed++;
    }
    if (!this.disposed) await this.check(true);
    this.note = failed
      ? `${failed} of ${ready.length} provider updates failed.`
      : `${ready.length === 1 ? "Provider updated" : `${ready.length} providers updated`}. New sessions will use the updated providers.`;
    this.draw();
  }
}
