import type { AgentMode, ApprovalLevel } from "../ipc";
import { icon } from "./icons";

export interface ModeOption {
  id: AgentMode;
  label: string;
  hint: string;
  /** The few words the menu shows on the mode's one line; `hint` is its tooltip. */
  short: string;
}

/**
 * The composer modes. `none` (shown as "Auto") is the default and is a real
 * choice: it sends no mode instructions and withholds no tools, so the agent
 * decides how to work. Plan and Ask are read-only; Build and Ultra are
 * unrestricted, Ultra with a friendlier, plain-word transcript.
 *
 * Exported so the paired phone can be handed the very same list (main.ts rides
 * it on the desk's row) instead of keeping a copy that could drift.
 */
export const MODES: ModeOption[] = [
  { id: "none", label: "Auto", hint: "The agent decides how to work", short: "Picks how to work" },
  {
    id: "plan",
    label: "Plan",
    hint: "Read-only: asks what matters, then writes the plan",
    short: "Writes a plan first"
  },
  {
    id: "ask",
    label: "Ask",
    hint: "Read-only: answers questions, changes nothing",
    short: "Answers, changes nothing"
  },
  {
    id: "build",
    label: "Build",
    hint: "Builds what you asked for and checks it works",
    short: "Builds and checks it"
  },
  {
    id: "ultra",
    label: "Ultra",
    hint: "Builds, with every step told in plain words",
    short: "Builds, every step told"
  },
  {
    id: "fast",
    label: "Fast",
    hint: "Quick answers: light thinking and big steps",
    short: "Quick, light thinking"
  },
  {
    id: "agentic",
    label: "Agentic",
    hint: "A helper agent does the heavy work and reports back",
    short: "A helper does the work"
  },
  {
    id: "motion",
    label: "Motion",
    hint: "Makes motion videos, with the video kit open from the start",
    short: "Makes motion videos"
  }
];

/** How the menu groups the modes. */
const SECTIONS: { title: string; modes: AgentMode[] }[] = [
  { title: "Talk", modes: ["ask", "plan"] },
  { title: "Build", modes: ["none", "build", "ultra", "fast", "motion"] },
  { title: "Hand off", modes: ["agentic"] }
];

/** The mode the menu marks as the one to pick when unsure. */
const RECOMMENDED: AgentMode = "ultra";

export interface ApprovalOption {
  id: ApprovalLevel;
  label: string;
  hint: string;
  icon: string;
}

/** The three approval levels, from most careful to least. */
export const APPROVALS: ApprovalOption[] = [
  {
    id: "ask",
    label: "Ask first",
    hint: "Asks before commands, deleting, the web, and anything outside the project",
    icon: "shield"
  },
  {
    id: "auto",
    label: "Approve for me",
    hint: "Works on its own and asks only before risky steps",
    icon: "shieldCheck"
  },
  {
    id: "full",
    label: "Full access",
    hint: "Never asks. Can change anything on this computer",
    icon: "shieldAlert"
  }
];

export function isAgentMode(value: string): value is AgentMode {
  return MODES.some((option) => option.id === value);
}

export function normalApproval(value: string | undefined): ApprovalLevel {
  return value === "ask" || value === "full" || value === "auto" ? value : "auto";
}

/**
 * One compact button showing the current mode and approval level; clicking it
 * opens the menu with both. It stays a single control in the composer.
 */
export class ModePicker {
  node: HTMLButtonElement;
  private labelEl: HTMLElement;
  private approvalEl: HTMLElement;
  private menu: HTMLElement | null = null;
  private selection: AgentMode = "none";
  private approval: ApprovalLevel = "auto";
  private disabled = false;
  private onChange: (mode: AgentMode) => void;
  private onApproval: (level: ApprovalLevel) => void;
  /** The user's own modes, and which one is picked (null: a built-in one). */
  private customModes: Array<{ id: string; name: string; description: string }> = [];
  private customActive: string | null = null;
  onCustom: ((id: string) => void) | null = null;
  /** When set, the menu lists only these modes (the Bridge side's agents know only these). */
  private only: ModeOption[] | null = null;

  constructor(onChange: (mode: AgentMode) => void, onApproval: (level: ApprovalLevel) => void) {
    this.onChange = onChange;
    this.onApproval = onApproval;
    this.node = document.createElement("button");
    this.node.type = "button";
    this.node.className = "mode-pill";
    this.node.setAttribute("aria-haspopup", "menu");

    this.approvalEl = document.createElement("span");
    this.approvalEl.className = "mode-pill-approval";
    this.node.appendChild(this.approvalEl);
    this.labelEl = document.createElement("span");
    this.labelEl.className = "mode-pill-name";
    this.node.appendChild(this.labelEl);
    const chevron = icon("chevron", 12);
    chevron.classList.add("mode-pill-chevron");
    this.node.appendChild(chevron);

    this.node.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleMenu();
    });
    document.addEventListener("mousedown", (event) => {
      const target = event.target as Node;
      if (this.menu?.contains(target) || this.node.contains(target)) return;
      this.closeMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.closeMenu();
    });

    this.render();
  }

  get value(): AgentMode {
    return this.selection;
  }

  /** Anything unrecognised falls back to "none", the default. */
  setSelection(mode: string) {
    this.selection = isAgentMode(mode) ? mode : "none";
    this.render();
  }

  setApproval(level: string | undefined) {
    this.approval = normalApproval(level);
    this.render();
  }

  setDisabled(disabled: boolean) {
    this.disabled = disabled;
    this.node.classList.toggle("busy", disabled);
    // The approval level can still change while a reply runs - the run reads
    // it at every step - so the menu stays reachable; only the modes wait.
    if (this.menu) this.redrawMenu();
  }

  private select(mode: AgentMode) {
    if (this.disabled) return;
    this.closeMenu();
    // Leaving a custom mode for its own base mode still counts as a change.
    if (this.selection === mode && this.customActive === null) return;
    this.customActive = null;
    this.setSelection(mode);
    this.onChange(mode);
  }

  /**
   * Show only these modes, or every mode again with null; an empty list shows
   * only the approval level. The picked mode is kept, so going back to Code
   * brings it back; one not listed shows as the first.
   */
  setOnly(modes: ModeOption[] | null) {
    this.only = modes;
    this.render();
    if (this.menu) this.redrawMenu();
  }

  /** The user's own modes, listed under "Your modes". */
  setCustomModes(modes: Array<{ id: string; name: string; description: string }>, active: string | null) {
    this.customModes = modes;
    this.customActive = active && modes.some((mode) => mode.id === active) ? active : null;
    this.render();
    if (this.menu) this.redrawMenu();
  }

  get customMode(): string | null {
    return this.customActive;
  }

  /** The approval level as the menu names it, for the model menu's Session mode row. */
  get approvalOption(): ApprovalOption {
    return APPROVALS.find((item) => item.id === this.approval) ?? APPROVALS[1];
  }

  /** Open the menu, as the model menu's Session mode row does; an open one stays open. */
  openMenu() {
    if (!this.menu) this.toggleMenu();
  }

  private selectCustom(id: string) {
    if (this.disabled) return;
    this.closeMenu();
    if (this.customActive === id) return;
    this.customActive = id;
    this.render();
    this.onCustom?.(id);
  }

  private selectApproval(level: ApprovalLevel) {
    this.closeMenu();
    if (this.approval === level) return;
    this.setApproval(level);
    this.onApproval(level);
  }

  private render() {
    const list = this.only ?? MODES;
    const builtIn = list.find((mode) => mode.id === this.selection) ?? list[0];
    const custom = this.only ? undefined : this.customModes.find((mode) => mode.id === this.customActive);
    const current = custom
      ? { label: custom.name, hint: custom.description || "Your own mode" }
      : builtIn;
    const approval = APPROVALS.find((item) => item.id === this.approval) ?? APPROVALS[1];
    if (!current) {
      this.labelEl.textContent = approval.label;
      this.approvalEl.replaceChildren(icon(approval.icon, 13));
      this.approvalEl.dataset["level"] = approval.id;
      this.node.title = `${approval.label}: ${approval.hint}
Click to change`;
      return;
    }
    this.labelEl.textContent = current.label;
    this.approvalEl.replaceChildren(icon(approval.icon, 13));
    this.approvalEl.dataset["level"] = approval.id;
    this.node.title = `${current.label}: ${current.hint}\n${approval.label}: ${approval.hint}\nClick to change`;
  }

  private sectionTitle(text: string): HTMLElement {
    const title = document.createElement("div");
    title.className = "mode-menu-section";
    title.textContent = text;
    return title;
  }

  /** One mode on one line: a round mark, its name, a few words, maybe a badge. */
  private row(
    label: string,
    short: string,
    hint: string,
    active: boolean,
    onPick: () => void,
    options: { badge?: string; disabled?: boolean } = {}
  ): HTMLButtonElement {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "model-menu-item mode-menu-item";
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String(active));
    if (active) item.classList.add("active");
    item.title = options.disabled ? "Modes change once this reply is done" : `${label}: ${hint}`;
    item.disabled = Boolean(options.disabled);
    const dot = document.createElement("span");
    dot.className = "mode-menu-dot";
    const name = document.createElement("span");
    name.className = "mode-menu-label";
    name.textContent = label;
    const sub = document.createElement("span");
    sub.className = "mode-menu-hint";
    sub.textContent = short;
    item.append(dot, name, sub);
    if (options.badge) {
      const badge = document.createElement("span");
      badge.className = "mode-menu-badge";
      badge.textContent = options.badge;
      item.appendChild(badge);
    }
    item.addEventListener("click", onPick);
    return item;
  }

  /** The three approval levels as one switch, with the picked one's meaning under it. */
  private approvalSwitch(): HTMLElement[] {
    const title = document.createElement("div");
    title.className = "mode-menu-heading";
    title.textContent = "Approvals";
    const strip = document.createElement("div");
    strip.className = "mode-seg";
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "Approvals");
    for (const level of APPROVALS) {
      const active = level.id === this.approval;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mode-seg-item";
      button.classList.toggle("active", active);
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", String(active));
      button.title = level.hint;
      button.append(icon(level.icon, 13), level.label);
      button.addEventListener("click", () => this.selectApproval(level.id));
      strip.appendChild(button);
    }
    const note = document.createElement("p");
    note.className = "mode-menu-note";
    note.textContent = this.approvalOption.hint;
    return [title, strip, note];
  }

  private fillMenu(menu: HTMLElement) {
    menu.replaceChildren();
    const list = this.only ?? MODES;
    if (list.length === 0) {
      menu.append(...this.approvalSwitch());
      return;
    }
    const sections = this.only ? [{ title: "Mode", modes: this.only.map((mode) => mode.id) }] : SECTIONS;
    // A mode not on a short list shows as its first one, as the pill does.
    const picked = (list.find((mode) => mode.id === this.selection) ?? list[0]).id;
    for (const section of sections) {
      menu.appendChild(this.sectionTitle(section.title));
      for (const id of section.modes) {
        const mode = list.find((option) => option.id === id);
        if (!mode) continue;
        menu.appendChild(
          this.row(
            mode.label,
            mode.short,
            mode.hint,
            mode.id === picked && (this.only !== null || this.customActive === null),
            () => this.select(mode.id),
            {
              badge: mode.id === RECOMMENDED && !this.only ? "Recommended" : undefined,
              disabled: this.disabled
            }
          )
        );
      }
    }
    if (this.customModes.length > 0 && !this.only) {
      menu.appendChild(this.sectionTitle("Your modes"));
      for (const mode of this.customModes) {
        const about = mode.description || "Your own mode";
        menu.appendChild(
          this.row(mode.name, about, about, mode.id === this.customActive, () => this.selectCustom(mode.id), {
            disabled: this.disabled
          })
        );
      }
    }
    const divider = document.createElement("div");
    divider.className = "model-menu-divider";
    menu.append(divider, ...this.approvalSwitch());
  }

  private redrawMenu() {
    if (!this.menu) return;
    this.fillMenu(this.menu);
  }

  private toggleMenu() {
    if (this.menu) {
      this.closeMenu();
      return;
    }
    const menu = document.createElement("div");
    menu.className = "model-menu mode-menu";
    menu.setAttribute("role", "menu");
    this.fillMenu(menu);

    // The composer sits at the bottom of the window, so the menu opens upward.
    document.body.appendChild(menu);
    menu.style.left = "0px";
    menu.style.top = "0px";
    const rect = this.node.getBoundingClientRect();
    const size = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - size.width - 8));
    const top = Math.max(8, rect.top - size.height - 6);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    this.menu = menu;
    this.node.classList.add("open");
  }

  private closeMenu() {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = null;
    this.node.classList.remove("open");
  }
}
