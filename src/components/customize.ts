import {
  api,
  type ConnectorCatalogEntry,
  type ConnectorStatus,
  type CustomCommand,
  type CustomMode,
  type SkillInfo
} from "../ipc";
import { connectorMark } from "./connector-logos";
import { icon } from "./icons";

/** What the Customize window needs from the app around it. */
export interface CustomizeHooks {
  /** The project the open chat works in, or null. */
  project: () => string | null;
  /** Put "/name " into the composer, ready for the task. */
  useSkill: (name: string) => void;
  /** Ask the AI to write a skill from the current chat. */
  makeSkillFromChat: () => void;
  /** Skills changed: the composer's "/" menu must follow. */
  changed: () => void;
  /** Open a web page in the user's browser. */
  openExternal: (url: string) => void;
  /** Custom commands or modes changed: the "/" menu and the mode menu follow. */
  modsChanged: () => void;
}

export type CustomizeTab = "skills" | "connectors" | "mods";

/** The built-in modes a custom mode can run as. */
const MODE_BASES: Array<[string, string]> = [
  ["build", "Build - makes changes and checks they work"],
  ["none", "Auto - the agent decides how to work"],
  ["ask", "Ask - read-only, answers questions"],
  ["plan", "Plan - read-only, writes a plan"]
];

const SCOPE_LABEL: Record<string, string> = {
  builtin: "Built in",
  personal: "Personal",
  project: "This project"
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A connector's name with its company's mark in front, when it has one. */
function connectorName(tag: "div" | "span", className: string, name: string, catalogId: string): HTMLElement {
  const node = el(tag, className, name);
  const mark = connectorMark(catalogId);
  if (mark) {
    const art = el("span", "connector-mark");
    art.innerHTML = mark;
    node.prepend(art);
  }
  return node;
}

function button(label: string, kind: "primary" | "secondary" | "danger" = "secondary") {
  const node = el("button", `btn ${kind}`, label);
  node.type = "button";
  return node;
}

/** Turn a title into a skill name: "My Landing Page" -> "my-landing-page". */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/**
 * Customize: the user's skills (and, as they arrive, connectors and mods), in
 * one window opened from the sidebar.
 */
export class CustomizePanel {
  private overlay: HTMLDivElement | null = null;
  private body!: HTMLElement;
  private status!: HTMLElement;
  private skills: SkillInfo[] = [];
  private tabButtons = new Map<CustomizeTab, HTMLButtonElement>();
  private tab: CustomizeTab = "skills";
  /** What the search box is filtering for; empty shows everything. */
  private query = "";
  private searchBox: HTMLInputElement | null = null;
  /** True while a form or sign-in view owns the body - search hides there. */
  private inForm = false;
  /** The live-state refresh while the Connectors tab is showing. */
  private poll: number | undefined;
  /** Set while Customize is drawn inside Settings instead of its own window. */
  private embedded: HTMLElement | null = null;
  /** Closes the window around the embedded Customize (Settings). */
  private leave: (() => void) | null = null;

  constructor(private hooks: CustomizeHooks) {}

  async open(tab: CustomizeTab = "skills") {
    if (this.overlay) return;
    const overlay = el("div", "modal-overlay");
    const modal = el("div", "modal customize-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Customize");

    const head = el("div", "customize-head");
    head.appendChild(el("div", "confirm-title", "Customize"));
    const close = el("button", "icon-btn customize-close");
    close.type = "button";
    close.title = "Close";
    close.setAttribute("aria-label", "Close");
    close.appendChild(icon("x", 16));
    close.addEventListener("click", () => this.close());
    head.appendChild(close);

    const tabs = this.tabStrip();
    const search = this.searchStrip();

    this.status = el("p", "customize-status");
    this.status.setAttribute("role", "status");
    this.body = el("div", "customize-body");
    modal.append(head, tabs, search, this.status, this.body);
    overlay.appendChild(modal);
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) this.close();
    });
    document.body.appendChild(overlay);
    document.addEventListener("keydown", this.onKey, true);
    this.overlay = overlay;
    await this.show(tab);
  }

  /**
   * Open on Connectors and go straight into connecting one (the composer's
   * Connectors menu): a gallery entry by its id, or an added connector that
   * waits for its browser sign-in. With no target, just the Connectors tab.
   */
  async connect(target?: { catalog: string } | { id: string; name: string }) {
    if (this.overlay) await this.show("connectors");
    else await this.open("connectors");
    if (!target) return;
    if ("id" in target) {
      await this.signInFlow(target.id, target.name);
      return;
    }
    const entry = (await api.connectorsCatalog().catch(() => [])).find((item) => item.id === target.catalog);
    if (!entry) return;
    if (entry.signIn && entry.fields.length === 0) await this.addAndSignIn(entry, {});
    else this.connectorForm(entry);
  }

  /** Skills / Connectors / Mods: the tab strip both ways of showing share. */
  private tabStrip(): HTMLElement {
    const tabs = el("div", "customize-tabs");
    const addTab = (id: CustomizeTab, iconName: string, label: string) => {
      const node = el("button", "customize-tab");
      node.type = "button";
      node.append(icon(iconName, 13), ` ${label}`);
      node.addEventListener("click", () => void this.show(id));
      tabs.appendChild(node);
      this.tabButtons.set(id, node);
    };
    addTab("skills", "zap", "Skills");
    addTab("connectors", "globe", "Connectors");
    addTab("mods", "settings", "Mods");
    return tabs;
  }

  /** The filter box the three tabs share; it lives outside the body so
   *  re-drawing a filtered list never drops its focus. */
  private searchStrip(): HTMLElement {
    const wrap = el("div", "customize-search");
    const input = el("input", "text-input customize-search-input") as HTMLInputElement;
    input.type = "search";
    input.setAttribute("aria-label", "Search");
    input.value = this.query;
    input.addEventListener("input", () => {
      this.query = input.value.trim().toLowerCase();
      if (!this.inForm) void this.show(this.tab);
    });
    wrap.appendChild(input);
    this.searchBox = input;
    return wrap;
  }

  /** Does any of the fields carry the query? (Empty query matches all.) */
  private matches(...fields: Array<string | undefined>): boolean {
    if (!this.query) return true;
    return fields.some((field) => (field ?? "").toLowerCase().includes(this.query));
  }

  /** Show the search box for list views, hide it under forms. */
  private searchVisible(visible: boolean) {
    this.inForm = !visible;
    this.searchBox?.parentElement?.classList.toggle("hidden", !visible);
  }

  /**
   * Draw Customize inside another window - the Settings section - instead of
   * its own. `leave` closes that window, for the actions that hand over to the
   * chat (Use a skill, Make one from this chat).
   */
  async mount(host: HTMLElement, tab: CustomizeTab, leave: () => void) {
    this.unmount();
    this.embedded = host;
    this.leave = leave;
    const tabs = this.tabStrip();
    const search = this.searchStrip();
    this.status = el("p", "customize-status");
    this.status.setAttribute("role", "status");
    this.body = el("div", "customize-body");
    host.append(tabs, search, this.status, this.body);
    await this.show(tab);
  }

  /** Take an embedded Customize down; nothing to do when it is not drawn. */
  unmount() {
    if (!this.embedded) return;
    this.stopPoll();
    this.embedded.textContent = "";
    this.embedded = null;
    this.leave = null;
    this.tabButtons.clear();
    this.searchBox = null;
    this.inForm = false;
  }

  private async show(tab: CustomizeTab) {
    this.tab = tab;
    for (const [id, node] of this.tabButtons) node.classList.toggle("active", id === tab);
    this.stopPoll();
    this.searchVisible(true);
    if (this.searchBox) {
      this.searchBox.placeholder =
        tab === "connectors" ? "Search connectors" : tab === "mods" ? "Search commands or modes" : "Search skills";
    }
    if (tab === "connectors") await this.showConnectors();
    else if (tab === "mods") await this.showMods();
    else await this.showSkills();
  }

  close() {
    // Inside Settings, closing means closing Settings.
    if (this.embedded) {
      const leave = this.leave;
      this.unmount();
      leave?.();
      return;
    }
    this.stopPoll();
    this.overlay?.remove();
    this.overlay = null;
    this.tabButtons.clear();
    this.searchBox = null;
    this.inForm = false;
    document.removeEventListener("keydown", this.onKey, true);
  }

  private stopPoll() {
    if (this.poll !== undefined) {
      window.clearInterval(this.poll);
      this.poll = undefined;
    }
  }

  // ── Mods ──────────────────────────────────────────────────────────────────

  private async showMods(message = "") {
    this.say(message);
    this.searchVisible(true);
    let commands: CustomCommand[] = [];
    let modes: CustomMode[] = [];
    try {
      const mods = await api.modsGet();
      commands = mods.commands;
      modes = mods.modes;
    } catch (error) {
      this.say(`Could not load mods: ${String(error)}`, true);
    }
    commands = commands.filter((command) => this.matches(command.name, command.description, command.prompt));
    modes = modes.filter((mode) => this.matches(mode.name, mode.description, mode.instructions));
    const body = this.body;
    body.replaceChildren();
    body.appendChild(
      el("p", "customize-lead", "Make HORMACHUELOS your own: commands you type as /name, and modes that work your way.")
    );

    // Commands
    body.appendChild(el("p", "skill-label", "Your commands"));
    body.appendChild(
      el("p", "customize-note", "A command sends a saved prompt. Type /name and the words after it fill in {input}. Example: /fb-post new milk tea flavor.")
    );
    const newCommand = button("New command", "primary");
    newCommand.addEventListener("click", () => this.commandForm(null));
    const commandActions = el("div", "customize-actions");
    commandActions.appendChild(newCommand);
    body.appendChild(commandActions);
    const commandList = el("div", "skill-list");
    if (commands.length === 0) {
      commandList.appendChild(el("p", "customize-empty", this.query ? "No commands match your search." : "No commands yet."));
    }
    for (const command of commands) {
      const row = el("div", "skill-row");
      const text = el("div", "skill-text");
      text.append(
        el("div", "skill-name", `/${command.name}`),
        el("p", "skill-desc", command.description || command.prompt.slice(0, 120))
      );
      const controls = el("div", "skill-controls");
      const edit = button("Edit");
      edit.addEventListener("click", () => this.commandForm(command));
      const remove = button("Delete", "danger");
      remove.addEventListener("click", async () => {
        if (!confirm(`Delete /${command.name}?`)) return;
        try {
          await api.modsDeleteCommand(command.name);
          this.hooks.modsChanged();
          await this.showMods(`Deleted /${command.name}.`);
        } catch (error) {
          this.say(String(error), true);
        }
      });
      controls.append(edit, remove);
      row.append(text, controls);
      commandList.appendChild(row);
    }
    body.appendChild(commandList);

    // Modes
    body.appendChild(el("p", "skill-label mods-section", "Your modes"));
    body.appendChild(
      el("p", "customize-note", "A mode adds your instructions to every message while it is picked in the mode menu. It keeps the rules and safety of the built-in mode it runs as.")
    );
    const newMode = button("New mode", "primary");
    newMode.addEventListener("click", () => this.modeForm(null));
    const modeActions = el("div", "customize-actions");
    modeActions.appendChild(newMode);
    body.appendChild(modeActions);
    const modeList = el("div", "skill-list");
    if (modes.length === 0) {
      modeList.appendChild(el("p", "customize-empty", this.query ? "No modes match your search." : "No modes yet."));
    }
    for (const mode of modes) {
      const row = el("div", "skill-row");
      const text = el("div", "skill-text");
      const title = el("div", "skill-title");
      const baseLabel = (MODE_BASES.find(([id]) => id === mode.base)?.[1] ?? mode.base).split(" - ")[0];
      title.append(el("span", "skill-name", mode.name), el("span", "skill-scope", `runs as ${baseLabel}`));
      text.append(title, el("p", "skill-desc", mode.description || mode.instructions.slice(0, 120)));
      const controls = el("div", "skill-controls");
      const edit = button("Edit");
      edit.addEventListener("click", () => this.modeForm(mode));
      const remove = button("Delete", "danger");
      remove.addEventListener("click", async () => {
        if (!confirm(`Delete the mode "${mode.name}"?`)) return;
        try {
          await api.modsDeleteMode(mode.id);
          this.hooks.modsChanged();
          await this.showMods(`Deleted ${mode.name}.`);
        } catch (error) {
          this.say(String(error), true);
        }
      });
      controls.append(edit, remove);
      row.append(text, controls);
      modeList.appendChild(row);
    }
    body.appendChild(modeList);
  }

  private field(label: string, input: HTMLElement, help = ""): HTMLElement {
    const wrap = el("label", "skill-field");
    wrap.append(el("span", "skill-label", label), input);
    if (help) wrap.appendChild(el("span", "skill-files", help));
    return wrap;
  }

  private commandForm(existing: CustomCommand | null) {
    this.say("");
    this.searchVisible(false);
    const body = this.body;
    body.replaceChildren();
    body.appendChild(el("p", "customize-lead", existing ? `Editing /${existing.name}` : "A new command"));
    const form = el("div", "skill-form");
    const name = el("input", "text-input");
    name.placeholder = "fb-post";
    name.value = existing?.name ?? "";
    name.addEventListener("blur", () => {
      name.value = slug(name.value.replace(/^\//, ""));
    });
    const description = el("input", "text-input");
    description.placeholder = "Write a Facebook post";
    description.value = existing?.description ?? "";
    const prompt = el("textarea", "text-input skill-instructions");
    prompt.placeholder =
      "Write a Facebook post for our milk tea shop about {input}. Friendly Taglish, 3 short lines, one call to action, 4 hashtags.";
    prompt.value = existing?.prompt ?? "";
    form.append(
      this.field("Name (you type /name)", name),
      this.field("What it does", description),
      this.field("Prompt it sends", prompt, "{input} is replaced by the words you type after the command.")
    );
    const actions = el("div", "customize-actions");
    const save = button("Save command", "primary");
    const cancel = button("Cancel");
    cancel.addEventListener("click", () => void this.showMods());
    save.addEventListener("click", async () => {
      const clean = slug(name.value.replace(/^\//, ""));
      name.value = clean;
      if (!clean) return this.say("Give the command a name.", true);
      if (!prompt.value.trim()) return this.say("Write the prompt it sends.", true);
      save.disabled = true;
      try {
        const saved = await api.modsSaveCommand(existing?.name ?? null, {
          name: clean,
          description: description.value,
          prompt: prompt.value
        });
        this.hooks.modsChanged();
        await this.showMods(`Saved /${saved.name}.`);
      } catch (error) {
        save.disabled = false;
        this.say(String(error), true);
      }
    });
    actions.append(save, cancel);
    body.append(form, actions);
    name.focus();
  }

  private modeForm(existing: CustomMode | null) {
    this.say("");
    this.searchVisible(false);
    const body = this.body;
    body.replaceChildren();
    body.appendChild(el("p", "customize-lead", existing ? `Editing ${existing.name}` : "A new mode"));
    const form = el("div", "skill-form");
    const name = el("input", "text-input");
    name.placeholder = "Game builder";
    name.maxLength = 40;
    name.value = existing?.name ?? "";
    const description = el("input", "text-input");
    description.placeholder = "Builds browser games with Phaser";
    description.value = existing?.description ?? "";
    const instructions = el("textarea", "text-input skill-instructions");
    instructions.placeholder =
      "Build every game with Phaser 3 in one index.html.\nAlways add sound on/off, a pause key and a score.\nTest it in the preview before you finish.";
    instructions.value = existing?.instructions ?? "";
    const base = el("select", "text-input");
    for (const [id, label] of MODE_BASES) {
      const option = el("option", undefined, label);
      option.value = id;
      option.selected = id === (existing?.base ?? "build");
      base.appendChild(option);
    }
    form.append(
      this.field("Name", name),
      this.field("One line about it", description),
      this.field("Instructions", instructions),
      this.field("Runs as", base, "Read-only bases (Ask, Plan) never change your files.")
    );
    const actions = el("div", "customize-actions");
    const save = button("Save mode", "primary");
    const cancel = button("Cancel");
    cancel.addEventListener("click", () => void this.showMods());
    save.addEventListener("click", async () => {
      if (!name.value.trim()) return this.say("Give the mode a name.", true);
      if (!instructions.value.trim()) return this.say("Write the mode's instructions.", true);
      save.disabled = true;
      try {
        const saved = await api.modsSaveMode({
          id: existing?.id ?? "",
          name: name.value,
          description: description.value,
          instructions: instructions.value,
          base: base.value
        });
        this.hooks.modsChanged();
        await this.showMods(`Saved ${saved.name} - pick it in the mode menu.`);
      } catch (error) {
        save.disabled = false;
        this.say(String(error), true);
      }
    });
    actions.append(save, cancel);
    body.append(form, actions);
    name.focus();
  }

  // ── Connectors ────────────────────────────────────────────────────────────

  private async showConnectors(message = "") {
    this.say(message);
    this.searchVisible(true);
    const body = this.body;
    body.replaceChildren();
    body.appendChild(
      el(
        "p",
        "customize-lead",
        "Connectors let the AI use your other apps - Notion, Supabase, Vercel, Canva, GitHub and more. Most sign in with one click in your browser - no token to create or paste. Sign-ins and tokens stay on this PC in Windows' secure storage. Under Ask for approval, the AI asks before every connector step; under Approve for me, before any step that changes something."
      )
    );

    const mine = el("div", "connector-list");
    body.appendChild(el("p", "skill-label", "Your connectors"));
    body.appendChild(mine);
    const paint = async () => {
      let list: ConnectorStatus[] = [];
      try {
        list = await api.connectorsList();
      } catch (error) {
        this.say(`Could not load connectors: ${String(error)}`, true);
      }
      mine.replaceChildren();
      const shown = list.filter((connector) => this.matches(connector.name, connector.tools.join(" ")));
      if (shown.length === 0) {
        mine.appendChild(el("p", "customize-empty", this.query ? "No connectors match your search." : "None yet - add one below."));
      }
      for (const connector of shown) mine.appendChild(this.connectorRow(connector));
      return list;
    };
    const list = await paint();
    // States change as connectors start: refresh while this tab is open.
    this.poll = window.setInterval(() => {
      if ((!this.overlay && !this.embedded) || !mine.isConnected) return this.stopPoll();
      void paint();
    }, 2500);

    body.appendChild(el("p", "skill-label connector-gallery-label", "Add a connector"));
    const gallery = el("div", "connector-gallery");
    let catalog: ConnectorCatalogEntry[] = [];
    try {
      catalog = await api.connectorsCatalog();
    } catch (error) {
      this.say(String(error), true);
    }
    const added = new Set(list.map((connector) => connector.catalog));
    const shownCatalog = catalog.filter((entry) => this.matches(entry.name, entry.summary));
    if (shownCatalog.length === 0 && this.query) {
      gallery.appendChild(el("p", "customize-empty", "No connectors in the gallery match your search."));
    }
    for (const entry of shownCatalog) {
      const card = el("div", "connector-card");
      // One line per card: the pitch only shows on hover, to keep the gallery short.
      card.title = entry.needsNode ? `${entry.summary}\nNeeds Node.js on this PC.` : entry.summary;
      card.append(connectorName("div", "skill-name connector-name", entry.name, entry.id));
      const again = added.has(entry.id) && !entry.id.startsWith("custom");
      const add = button(entry.signIn ? (again ? "Sign in again" : "Sign in") : again ? "Add another" : "Add");
      // A sign-in connector with nothing to fill in goes straight to the browser.
      add.addEventListener("click", () =>
        entry.signIn && entry.fields.length === 0 ? void this.addAndSignIn(entry, {}) : this.connectorForm(entry)
      );
      card.appendChild(add);
      gallery.appendChild(card);
    }
    body.appendChild(gallery);
  }

  private connectorRow(connector: ConnectorStatus): HTMLElement {
    const row = el("div", `skill-row${connector.enabled ? "" : " off"}`);
    const text = el("div", "skill-text");
    const title = el("div", "skill-title");
    const stateText =
      connector.state === "connected"
        ? `Connected · ${connector.tools.length} tool${connector.tools.length === 1 ? "" : "s"}`
        : connector.state === "starting"
          ? "Connecting…"
          : connector.state === "signin"
            ? "Sign in needed"
            : connector.state === "error"
              ? "Problem"
              : "Off";
    title.append(
      connectorName("span", "skill-name", connector.name, connector.catalog),
      el("span", `skill-scope connector-state state-${connector.state}`, stateText)
    );
    text.appendChild(title);
    if (connector.state === "signin") {
      text.appendChild(el("p", "skill-desc", "Sign in through your browser to connect it."));
    } else if (connector.state === "error" && connector.error) {
      text.appendChild(el("p", "skill-desc connector-error", connector.error));
    } else if (connector.tools.length > 0) {
      text.appendChild(el("p", "skill-files", connector.tools.slice(0, 8).join(", ") + (connector.tools.length > 8 ? "…" : "")));
    }
    if (!connector.hasSecrets && connector.auth !== "oauth" && connector.state !== "signin") {
      text.appendChild(el("p", "skill-desc connector-error", "Its token is missing - remove it and add it again."));
    }

    const controls = el("div", "skill-controls");
    const toggle = el("label", "skill-toggle");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = connector.enabled;
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        await api.connectorsSetEnabled(connector.id, box.checked);
        this.say(`${connector.name} is ${box.checked ? "on" : "off"}.`);
      } catch (error) {
        this.say(String(error), true);
      }
    });
    toggle.append(box, " On");
    const retry = button("Retry");
    retry.disabled = !connector.enabled;
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      await api.connectorsRestart(connector.id).catch((error) => this.say(String(error), true));
    });
    const remove = button("Remove", "danger");
    remove.addEventListener("click", async () => {
      if (!confirm(`Remove ${connector.name}? Its token is deleted from this PC too.`)) return;
      try {
        await api.connectorsRemove(connector.id);
        await this.showConnectors(`Removed ${connector.name}.`);
      } catch (error) {
        this.say(String(error), true);
      }
    });
    controls.append(toggle, retry);
    if (connector.state === "signin") {
      const signIn = button("Sign in", "primary");
      signIn.addEventListener("click", () => void this.signInFlow(connector.id, connector.name));
      controls.appendChild(signIn);
    } else if (connector.auth === "oauth" && connector.signedIn) {
      const signOut = button("Sign out");
      signOut.addEventListener("click", async () => {
        if (!confirm(`Sign ${connector.name} out? The AI loses access until you sign in again.`)) return;
        await api.connectorsSignOut(connector.id).catch((error) => this.say(String(error), true));
        this.say(`Signed out of ${connector.name}.`);
      });
      controls.appendChild(signOut);
    }
    controls.appendChild(remove);
    row.append(text, controls);
    return row;
  }

  /** Add a sign-in connector, then send the user to the browser to sign in. */
  private async addAndSignIn(entry: ConnectorCatalogEntry, values: Record<string, string>) {
    this.say(`Adding ${entry.name}…`);
    let id: string;
    try {
      ({ id } = await api.connectorsAdd(entry.id, values));
    } catch (error) {
      this.say(String(error), true);
      return;
    }
    await this.signInFlow(id, entry.name);
  }

  /**
   * The browser round trip: the sign-in page opens in the browser and this
   * waits for the user to finish there, with a way to stop waiting.
   */
  private async signInFlow(id: string, name: string) {
    this.stopPoll();
    this.searchVisible(false);
    const body = this.body;
    body.replaceChildren();
    body.appendChild(el("p", "customize-lead", `Sign in to ${name}`));
    body.appendChild(
      el(
        "p",
        "customize-note",
        `Your browser is opening ${name}'s sign-in page. Sign in there and allow access - this screen moves on by itself when you are done.`
      )
    );
    const actions = el("div", "customize-actions");
    const cancel = button("Stop waiting");
    cancel.addEventListener("click", () => void api.connectorsCancelSignIn());
    actions.appendChild(cancel);
    body.appendChild(actions);
    this.say("Waiting for the browser…");
    try {
      await api.connectorsSignIn(id);
      await this.showConnectors(`${name} is signed in - it is connecting now.`);
    } catch (error) {
      const text = String(error);
      await this.showConnectors(
        /cancel/i.test(text) ? `${name} was not signed in. Press Sign in on it to try again.` : text
      );
      if (!/cancel/i.test(text)) this.say(text, true);
    }
  }

  private connectorForm(entry: ConnectorCatalogEntry) {
    this.stopPoll();
    this.say("");
    this.searchVisible(false);
    const body = this.body;
    body.replaceChildren();
    body.appendChild(el("p", "customize-lead", `Add ${entry.name}`));
    body.appendChild(el("p", "customize-note", entry.summary));
    if (entry.setupUrl) {
      const link = el("button", "link-btn", entry.fields.length ? "Where do I get the token? →" : "How to set it up →");
      link.type = "button";
      link.addEventListener("click", () => this.hooks.openExternal(entry.setupUrl));
      body.appendChild(link);
    }
    if (entry.needsNode) {
      body.appendChild(
        el("p", "customize-note", "This connector runs with Node.js. If it is not installed, get the LTS version from nodejs.org first. The first start downloads it and can take a minute.")
      );
    }
    const form = el("div", "skill-form");
    const inputs = new Map<string, HTMLInputElement>();
    for (const field of entry.fields) {
      const input = el("input", "text-input");
      input.type = field.secret ? "password" : "text";
      input.placeholder = field.placeholder;
      input.autocomplete = "off";
      input.spellcheck = false;
      if (field.key === "read_only") input.value = "yes";
      inputs.set(field.key, input);
      const wrap = el("label", "skill-field");
      wrap.append(el("span", "skill-label", field.label + (field.required ? "" : "")), input);
      if (field.help) wrap.appendChild(el("span", "skill-files", field.help));
      form.appendChild(wrap);
    }
    if (entry.fields.length === 0) {
      form.appendChild(el("p", "customize-note", "Nothing to fill in - just add it."));
    }
    if (entry.signIn) {
      form.appendChild(el("p", "customize-note", `Next, your browser opens ${entry.name}'s sign-in page - no token needed.`));
    }
    const actions = el("div", "customize-actions");
    const add = button(entry.signIn ? `Sign in with ${entry.name}` : "Add connector", "primary");
    const cancel = button("Cancel");
    cancel.addEventListener("click", () => void this.showConnectors());
    add.addEventListener("click", async () => {
      const values: Record<string, string> = {};
      for (const field of entry.fields) {
        const value = inputs.get(field.key)?.value.trim() ?? "";
        if (field.required && !value) return this.say(`${field.label} is required.`, true);
        values[field.key] = value;
      }
      add.disabled = true;
      if (entry.signIn) {
        await this.addAndSignIn(entry, values);
        return;
      }
      this.say("Adding…");
      try {
        await api.connectorsAdd(entry.id, values);
        // The typed token leaves the screen as soon as it is stored.
        for (const input of inputs.values()) input.value = "";
        await this.showConnectors(`${entry.name} added - it is connecting now.`);
      } catch (error) {
        add.disabled = false;
        this.say(String(error), true);
      }
    });
    actions.append(add, cancel);
    body.append(form, actions);
    inputs.values().next().value?.focus();
  }

  private onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    }
  };

  private say(text: string, error = false) {
    this.status.textContent = text;
    this.status.classList.toggle("error", error);
  }

  // ── Skills ────────────────────────────────────────────────────────────────

  private async loadSkills() {
    try {
      this.skills = await api.skillsList(this.hooks.project());
    } catch (error) {
      this.skills = [];
      this.say(`Could not load skills: ${String(error)}`, true);
    }
  }

  private async showSkills(message = "") {
    await this.loadSkills();
    this.say(message);
    this.searchVisible(true);
    const body = this.body;
    body.replaceChildren();

    body.appendChild(
      el(
        "p",
        "customize-lead",
        "Skills teach the AI how you like a kind of task done. It opens a skill by itself when your request matches it, or type / and pick one in the chat box."
      )
    );

    const actions = el("div", "customize-actions");
    const create = button("New skill", "primary");
    create.addEventListener("click", () => this.editSkill(null));
    const fromChat = button("Make one from this chat");
    fromChat.title = "The AI writes a skill from what you did in the open chat";
    fromChat.addEventListener("click", () => {
      this.close();
      this.hooks.makeSkillFromChat();
    });
    const importBtn = button("Import");
    importBtn.addEventListener("click", () => this.importSkill());
    actions.append(create, fromChat, importBtn);
    body.appendChild(actions);

    const list = el("div", "skill-list");
    const shown = this.skills.filter((skill) => this.matches(skill.name, skill.description));
    if (shown.length === 0) {
      list.appendChild(el("p", "customize-empty", this.query ? "No skills match your search." : "No skills yet."));
    }
    for (const skill of shown) list.appendChild(this.skillRow(skill));
    body.appendChild(list);
  }

  private skillRow(skill: SkillInfo): HTMLElement {
    const row = el("div", `skill-row${skill.enabled ? "" : " off"}${skill.locked ? " locked" : ""}`);
    const text = el("div", "skill-text");
    const title = el("div", "skill-title");
    title.append(el("span", "skill-name", `/${skill.name}`), el("span", `skill-scope scope-${skill.scope}`, SCOPE_LABEL[skill.scope] ?? skill.scope));
    if (skill.locked) {
      const lock = el("span", "skill-scope scope-locked", "Roblox plan");
      lock.title = "Part of the Roblox plan. Your plan does not include it, so the AI cannot use it.";
      title.appendChild(lock);
    }
    text.append(title, el("p", "skill-desc", skill.description || "No description."));
    if (skill.files.length > 0) {
      text.appendChild(el("p", "skill-files", `${skill.files.length} file${skill.files.length === 1 ? "" : "s"}: ${skill.files.slice(0, 4).join(", ")}${skill.files.length > 4 ? "…" : ""}`));
    }

    const controls = el("div", "skill-controls");
    const toggle = el("label", "skill-toggle");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = skill.enabled;
    box.disabled = skill.locked;
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        await api.skillsSetEnabled(this.hooks.project(), skill.scope, skill.name, box.checked);
        this.hooks.changed();
        await this.showSkills(`${skill.name} is ${box.checked ? "on" : "off"}.`);
      } catch (error) {
        box.checked = !box.checked;
        box.disabled = false;
        this.say(String(error), true);
      }
    });
    toggle.append(box, " On");
    toggle.title = skill.locked ? "Part of the Roblox plan: the AI cannot use it on your plan" : "Off: the AI does not see this skill";

    const use = button("Use");
    use.disabled = !skill.enabled || skill.locked;
    use.addEventListener("click", () => {
      this.close();
      this.hooks.useSkill(skill.name);
    });
    const edit = button(skill.scope === "builtin" ? "Copy & edit" : "Edit");
    edit.title =
      skill.scope === "builtin"
        ? "Built-in skills are read-only: this makes your own copy to change"
        : "Change this skill";
    edit.disabled = skill.locked;
    edit.addEventListener("click", () => void this.openForEdit(skill));
    controls.append(toggle, use, edit);
    if (skill.scope !== "builtin") {
      const remove = button("Delete", "danger");
      remove.addEventListener("click", async () => {
        if (!confirm(`Delete the skill "${skill.name}"?`)) return;
        try {
          await api.skillsDelete(this.hooks.project(), skill.scope, skill.name);
          this.hooks.changed();
          await this.showSkills(`Deleted ${skill.name}.`);
        } catch (error) {
          this.say(String(error), true);
        }
      });
      controls.appendChild(remove);
    }
    row.append(text, controls);
    return row;
  }

  private async openForEdit(skill: SkillInfo) {
    try {
      const full = await api.skillsGet(this.hooks.project(), skill.name);
      this.editSkill({
        name: full.name,
        description: full.description,
        instructions: full.instructions,
        // A built-in skill is copied into a personal one.
        scope: full.scope === "builtin" ? "personal" : full.scope
      });
    } catch (error) {
      this.say(String(error), true);
    }
  }

  private scopePicker(current: string): HTMLSelectElement {
    const select = el("select", "text-input skill-scope-pick");
    const project = this.hooks.project();
    const options: Array<[string, string]> = [["personal", "Personal - every project"]];
    if (project) options.push(["project", "This project only"]);
    for (const [value, label] of options) {
      const option = el("option", undefined, label);
      option.value = value;
      option.selected = value === current;
      select.appendChild(option);
    }
    return select;
  }

  private editSkill(
    draft: { name: string; description: string; instructions: string; scope: string } | null
  ) {
    const original = draft?.name ?? null;
    this.say("");
    this.searchVisible(false);
    const body = this.body;
    body.replaceChildren();
    body.appendChild(el("p", "customize-lead", draft ? `Editing /${draft.name}` : "A new skill"));

    const form = el("div", "skill-form");
    const name = el("input", "text-input");
    name.placeholder = "Name, e.g. brand-landing-page";
    name.value = draft?.name ?? "";
    name.addEventListener("blur", () => {
      name.value = slug(name.value);
    });
    const description = el("input", "text-input");
    description.placeholder = "When should the AI use it? e.g. Build a landing page in our brand style";
    description.maxLength = 1024;
    description.value = draft?.description ?? "";
    const instructions = el("textarea", "text-input skill-instructions");
    instructions.placeholder =
      "The instructions, step by step. For example:\n1. Use our colors #8e3a1c and #f1e4c6\n2. Always add a Messenger button\n3. Prices in pesos like ₱1,250";
    instructions.value = draft?.instructions ?? "";
    const scope = this.scopePicker(draft?.scope ?? "personal");

    const label = (text: string, field: HTMLElement) => {
      const wrap = el("label", "skill-field");
      wrap.append(el("span", "skill-label", text), field);
      return wrap;
    };
    form.append(
      label("Name", name),
      label("When to use it", description),
      label("Instructions", instructions),
      label("Keep it for", scope)
    );

    const actions = el("div", "customize-actions");
    const save = button("Save skill", "primary");
    const cancel = button("Cancel");
    cancel.addEventListener("click", () => void this.showSkills());
    save.addEventListener("click", async () => {
      const cleanName = slug(name.value);
      name.value = cleanName;
      if (!cleanName) return this.say("Give the skill a name.", true);
      if (!description.value.trim()) return this.say("Say when the AI should use it.", true);
      if (!instructions.value.trim()) return this.say("Write the instructions.", true);
      save.disabled = true;
      try {
        await api.skillsSave(this.hooks.project(), scope.value, cleanName, description.value, instructions.value);
        // A rename leaves the old folder behind: remove it.
        if (original && original !== cleanName && draft && draft.scope === scope.value) {
          await api.skillsDelete(this.hooks.project(), draft.scope, original).catch(() => {});
        }
        this.hooks.changed();
        await this.showSkills(`Saved /${cleanName}.`);
      } catch (error) {
        save.disabled = false;
        this.say(String(error), true);
      }
    });
    actions.append(save, cancel);
    body.append(form, actions);
    name.focus();
  }

  private importSkill() {
    this.say("");
    this.searchVisible(false);
    const body = this.body;
    body.replaceChildren();
    body.appendChild(el("p", "customize-lead", "Import a skill"));
    body.appendChild(
      el(
        "p",
        "customize-note",
        "Choose a SKILL.md file or a skill folder on this PC, or paste a link to a SKILL.md (a GitHub file link works). Only import skills from people you trust - a skill tells the AI what to do."
      )
    );
    const form = el("div", "skill-form");
    const source = el("input", "text-input");
    source.placeholder = "C:\\Users\\you\\Downloads\\my-skill   or   https://github.com/.../SKILL.md";
    const scope = this.scopePicker("personal");
    const chooseFile = button("Choose file…");
    const chooseFolder = button("Choose folder…");
    const choose = (pick: () => Promise<string | null>) => async () => {
      try {
        const picked = await pick();
        if (picked) source.value = picked;
      } catch (error) {
        this.say(String(error), true);
      }
    };
    chooseFile.addEventListener("click", choose(() => api.pickFilePath()));
    chooseFolder.addEventListener("click", choose(() => api.pickFolder("Choose a skill folder")));
    const pickers = el("div", "customize-actions");
    pickers.append(chooseFile, chooseFolder);
    form.append(pickers, source, scope);
    const actions = el("div", "customize-actions");
    const go = button("Import", "primary");
    const cancel = button("Cancel");
    cancel.addEventListener("click", () => void this.showSkills());
    go.addEventListener("click", async () => {
      if (!source.value.trim()) return this.say("Choose a file or folder, or paste a link first.", true);
      go.disabled = true;
      this.say("Importing…");
      try {
        const info = await api.skillsImport(this.hooks.project(), scope.value, source.value);
        this.hooks.changed();
        await this.showSkills(`Imported /${info.name}.`);
      } catch (error) {
        go.disabled = false;
        this.say(String(error), true);
      }
    });
    actions.append(go, cancel);
    body.append(form, actions);
    source.focus();
  }
}
