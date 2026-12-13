import "./bridge.css";
import { icon } from "./icons";
import { showRichMenu } from "./rich-menu";
import { providerMark } from "./provider-logos";
import { effortName, selectionLabel, type BridgeAgent, type BridgeModel, type BridgeSelection } from "../bridge";

/** The company behind each driver, for its mark. */
const AGENT_COMPANY: Record<string, string> = {
  claude: "Anthropic",
  codex: "OpenAI",
  gemini: "Google",
  antigravity: "Google",
  opencode: "OpenCode",
  deepseek: "DeepSeek",
  commandcode: "Command Code",
  hormachuelos: "HORMACHUELOS",
  grok: "xAI",
  minimax: "MiniMax"
};

/**
 * Marks for agents whose maker the shared logo set (generated from the site's
 * assets) does not carry: drawn here in `currentColor`.
 */
const ARCH =
  "M40 1010C150 900 250 700 330 350C390 110 480 0 600 0C720 0 810 110 870 350C950 700 1050 900 1160 1010C1210 1060 1190 1110 1130 1100C1040 1085 960 1000 860 820C760 650 690 598 600 598C510 598 440 650 340 820C240 1000 160 1085 70 1100C10 1110-10 1060 40 1010Z";

const AGENT_SVG: Record<string, string> = {
  // Antigravity's own arch, in its colours (blue body, green and red at the top).
  antigravity: `<svg viewBox="0 0 1200 1106" aria-hidden="true" focusable="false"><defs><radialGradient id="agy-green" cx="380" cy="160" r="480" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#84c44c"/><stop offset="1" stop-color="#84c44c" stop-opacity="0"/></radialGradient><radialGradient id="agy-red" cx="880" cy="230" r="430" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ea4f4f"/><stop offset="1" stop-color="#ea4f4f" stop-opacity="0"/></radialGradient></defs><path fill="#3a88ff" d="${ARCH}"/><path fill="url(#agy-green)" d="${ARCH}"/><path fill="url(#agy-red)" d="${ARCH}"/></svg>`,
  copilot:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>',
  pi: '<svg viewBox="165.29 165.29 469.43 469.43" fill="currentColor" aria-hidden="true" focusable="false"><path fill-rule="evenodd" d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z"/><path d="M517.36 400H634.72V634.72H517.36Z"/></svg>'
};

/** A driver's logo markup, or "" when it has none. */
let markCount = 0;
function agentSvg(driver: string): string {
  const own = Object.hasOwn(AGENT_SVG, driver) ? AGENT_SVG[driver] : undefined;
  const company = Object.hasOwn(AGENT_COMPANY, driver) ? AGENT_COMPANY[driver] : undefined;
  const svg = own ?? providerMark(company);
  // Each copy gets its own gradient ids: a hidden copy's gradients would blank the rest.
  const n = ++markCount;
  return svg.replace(/agy-(green|red)/g, `agy-$1-${n}`);
}

/** Model names that come from another maker (through a custom endpoint), and whose mark they get. */
const MODEL_MAKERS: Array<[RegExp, string]> = [
  [/deepseek/i, "DeepSeek"],
  [/gpt|codex|openai/i, "OpenAI"],
  [/gemini|gemma/i, "Google"],
  [/qwen/i, "Alibaba"],
  [/kimi/i, "Moonshot AI"],
  [/glm/i, "Zhipu AI"],
  [/grok/i, "xAI"],
  [/minimax/i, "MiniMax"]
];

/** A model's mark: its maker's when the name gives one away, else the agent's own. */
function modelMark(model: BridgeModel, driver: string | null | undefined): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "bridge-model-mark";
  const named = `${model.label} ${model.value}`;
  // Antigravity's models all show Antigravity's own mark, not Google's "G".
  const maker = driver === "antigravity" ? undefined : MODEL_MAKERS.find(([pattern]) => pattern.test(named))?.[1];
  const svg = maker ? providerMark(maker) : driver ? agentSvg(driver) : "";
  if (svg) mark.innerHTML = svg;
  return mark;
}

/**
 * The empty Bridge chat's row: every agent maker's logo, in its own colours,
 * where the Code side shows the leafy name and Chuelo. Agents without a logo
 * are left out rather than shown as plugs.
 */
export function bridgeWelcomeMarks(): HTMLElement {
  const row = document.createElement("div");
  row.className = "bridge-welcome-marks";
  row.setAttribute("aria-hidden", "true");
  const drivers = new Set([...Object.keys(AGENT_COMPANY), ...Object.keys(AGENT_SVG)]);
  drivers.delete("hormachuelos");
  for (const driver of drivers) {
    const svg = agentSvg(driver);
    if (!svg) continue;
    const tile = document.createElement("span");
    tile.className = "bridge-welcome-mark";
    tile.innerHTML = svg;
    row.appendChild(tile);
  }
  return row;
}

/** A driver's mark (its maker's logo), or a plug when there is none. */
export function bridgeMark(driver: string | null | undefined, size = 14): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "bridge-mark";
  const svg = driver ? agentSvg(driver) : "";
  if (svg) mark.innerHTML = svg;
  else mark.appendChild(icon("plug", size));
  return mark;
}

export interface BridgePickerHooks {
  /** Another agent was picked on the rail. */
  pickAgent: (id: string) => void;
  /** Look for installed agents, and their models, again. */
  refresh: () => void;
  /** The model, reasoning level or speed changed. */
  select: (selection: BridgeSelection) => void;
  /** Open the Providers page (add, turn off or set up providers). */
  manage: () => void;
  /** Send the next message to this agent too, side by side (null: stop). */
  compare: (id: string | null) => void;
}

/**
 * The Bridge side's pill in the composer, where the model pill sits on the
 * Code side. Its menu is laid out like the Split model menu: the installed
 * agents on a rail, the picked agent's models in the middle, the reasoning
 * levels on the right, and Standard or Fast along the bottom. Ctrl+1..9
 * picks a model while it is open.
 */
export class BridgePicker {
  node: HTMLButtonElement;
  private markEl: HTMLElement;
  private nameEl: HTMLElement;
  private menu: HTMLElement | null = null;
  private query = "";
  private agents: BridgeAgent[] = [];
  private agent: string | null = null;
  /** The agent the next message also goes to, side by side. */
  private compare: string | null = null;
  private models: BridgeModel[] = [];
  private loading = false;
  private selection: BridgeSelection = { model: null, effort: null, fast: false };
  private readonly hooks: BridgePickerHooks;
  private readonly closeOnOutside = (event: MouseEvent) => {
    const target = event.target as Node;
    if (this.menu && !this.menu.contains(target) && !this.node.contains(target)) this.close();
  };
  private readonly keys = (event: KeyboardEvent) => {
    if (!this.menu) return;
    if (event.key === "Escape") {
      this.close();
      this.node.focus();
      return;
    }
    const digit = Number(event.key);
    if ((event.ctrlKey || event.metaKey) && digit >= 1 && digit <= 9) {
      const model = this.visibleModels()[digit - 1];
      if (model) {
        event.preventDefault();
        this.choose({ ...this.selection, model: model.value });
      }
    }
  };

  constructor(hooks: BridgePickerHooks) {
    this.hooks = hooks;
    this.node = document.createElement("button");
    this.node.type = "button";
    this.node.className = "model-pill bridge-pill";
    this.node.setAttribute("aria-haspopup", "dialog");
    this.node.title = "Coding agent, model and reasoning";
    this.markEl = document.createElement("span");
    this.markEl.className = "bridge-pill-mark";
    this.nameEl = document.createElement("span");
    this.nameEl.className = "model-pill-name";
    this.node.append(this.markEl, this.nameEl, icon("down", 12));
    this.node.addEventListener("click", () => (this.menu ? this.close() : this.open()));
    this.paint();
  }

  set(state: {
    agents: BridgeAgent[];
    agent: string | null;
    models: BridgeModel[];
    loading: boolean;
    selection: BridgeSelection;
    compare?: string | null;
  }): void {
    this.agents = state.agents;
    this.agent = state.agent;
    this.compare = state.compare ?? null;
    this.models = state.models;
    this.loading = state.loading;
    this.selection = state.selection;
    this.paint();
    if (this.menu) this.draw(this.menu);
  }

  private agentMark(id: string | null, size = 14): HTMLElement {
    const agent = this.agents.find((item) => item.id === id);
    return bridgeMark(agent?.driver ?? id, size);
  }

  private paint() {
    const agent = this.agents.find((item) => item.id === this.agent);
    this.markEl.replaceChildren(this.agentMark(agent?.id ?? null, 13));
    const twin = this.agents.find((item) => item.id === this.compare && item.id !== this.agent);
    this.nameEl.textContent = agent
      ? `${agent.name} · ${selectionLabel(this.models, this.selection)}${twin ? ` + ${twin.name}` : ""}`
      : this.agents.length
        ? "Pick an agent"
        : "No agent found";
    this.node.classList.toggle("none", this.agents.length === 0);
  }

  private visibleModels(): BridgeModel[] {
    const query = this.query.trim().toLowerCase();
    if (!query) return this.models;
    return this.models.filter((model) =>
      `${model.label} ${model.value} ${model.description}`.toLowerCase().includes(query)
    );
  }

  private choose(selection: BridgeSelection) {
    const model = this.models.find((item) => item.value === selection.model) ?? this.models[0];
    // Keep only what the newly picked model offers.
    const fitted: BridgeSelection = {
      model: selection.model,
      effort: selection.effort && model && !model.efforts.includes(selection.effort) ? null : selection.effort,
      fast: selection.fast && (!model || model.fast)
    };
    this.selection = fitted;
    this.hooks.select(fitted);
    this.paint();
    if (this.menu) this.draw(this.menu);
  }

  private open() {
    const menu = document.createElement("div");
    menu.className = "bridge-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Coding agent, model and reasoning");
    this.query = "";
    this.draw(menu);
    document.body.appendChild(menu);
    const pill = this.node.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(pill.left, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.bottom = `${Math.max(8, innerHeight - pill.top + 6)}px`;
    this.menu = menu;
    this.node.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", this.closeOnOutside, true);
    document.addEventListener("keydown", this.keys, true);
    menu.querySelector<HTMLInputElement>(".bridge-search input")?.focus();
  }

  /** Open the menu (a split pane's copy of the pill asks for it). */
  openMenu(): void {
    if (!this.menu) this.open();
  }

  close(): void {
    this.menu?.remove();
    this.menu = null;
    this.node.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", this.closeOnOutside, true);
    document.removeEventListener("keydown", this.keys, true);
  }

  private draw(menu: HTMLElement) {
    const scroll = menu.querySelector(".bridge-models-list")?.scrollTop ?? 0;
    const focused = document.activeElement?.closest(".bridge-search") !== null && menu.contains(document.activeElement);
    menu.textContent = "";
    menu.append(this.drawRail(), this.drawModels(), this.drawReasoning(), this.drawFoot());
    const list = menu.querySelector(".bridge-models-list");
    if (list) list.scrollTop = scroll;
    if (focused) {
      const input = menu.querySelector<HTMLInputElement>(".bridge-search input");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }
  }

  private drawRail(): HTMLElement {
    const rail = document.createElement("div");
    rail.className = "bridge-rail";
    rail.setAttribute("role", "listbox");
    rail.setAttribute("aria-label", "Coding agents on this PC");
    for (const agent of this.agents) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "bridge-rail-agent";
      const on = agent.id === this.agent;
      button.classList.toggle("active", on);
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(on));
      button.title = agent.version ? `${agent.name} ${agent.version}` : agent.name;
      button.appendChild(this.agentMark(agent.id, 16));
      button.addEventListener("click", () => {
        if (agent.id !== this.agent) this.hooks.pickAgent(agent.id);
      });
      rail.appendChild(button);
    }
    const add = document.createElement("button");
    add.type = "button";
    add.className = "bridge-rail-agent bridge-rail-add";
    add.title = "Add or set up providers";
    add.setAttribute("aria-label", "Add or set up providers");
    add.appendChild(icon("plus", 15));
    add.addEventListener("click", () => {
      this.close();
      this.hooks.manage();
    });
    rail.appendChild(add);
    const again = document.createElement("button");
    again.type = "button";
    again.className = "bridge-rail-again";
    again.title = "Check again for agents and models";
    again.setAttribute("aria-label", "Check again for agents and models");
    again.appendChild(icon("refresh", 14));
    again.addEventListener("click", () => this.hooks.refresh());
    rail.appendChild(again);
    return rail;
  }

  private drawModels(): HTMLElement {
    const column = document.createElement("div");
    column.className = "bridge-models";
    const search = document.createElement("label");
    search.className = "bridge-search";
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = "Search models";
    input.value = this.query;
    input.setAttribute("aria-label", "Search models");
    const list = document.createElement("div");
    list.className = "bridge-models-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Models");
    input.addEventListener("input", () => {
      this.query = input.value;
      // Redraw only the list so the search input keeps focus and IME composition intact (M21).
      this.drawModelsList(list);
    });
    search.append(icon("search", 14), input);
    column.append(search, list);
    this.drawModelsList(list);
    return column;
  }

  private drawModelsList(list: HTMLElement): void {
    list.textContent = "";
    const note = (text: string) => {
      const p = document.createElement("p");
      p.className = "bridge-note";
      p.textContent = text;
      list.appendChild(p);
    };
    if (!this.agents.length) {
      note("No provider is ready. Install a coding agent and sign in to it once in a terminal, or set one up with the + on the left.");
      return;
    }
    if (!this.agent) {
      note("Pick an agent on the left.");
      return;
    }
    if (this.loading && !this.models.length) {
      note("Asking the agent which models it has...");
      return;
    }
    if (!this.models.length) {
      note("The agent did not list its models. It answers with its own default; press refresh to ask again.");
      return;
    }
    const shown = this.visibleModels();
    if (!shown.length) note("No model matches.");
    shown.forEach((model, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "bridge-model";
      const on = model.value === this.selection.model || (!this.selection.model && index === 0 && !this.query);
      row.classList.toggle("active", on);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(on));
      const check = document.createElement("span");
      check.className = "bridge-model-check";
      if (on) check.appendChild(icon("check", 14));
      const text = document.createElement("span");
      text.className = "bridge-model-text";
      const name = document.createElement("span");
      name.className = "bridge-model-name";
      name.textContent = model.label;
      text.appendChild(name);
      if (model.description) {
        const description = document.createElement("span");
        description.className = "bridge-model-description";
        description.textContent = model.description;
        text.appendChild(description);
      }
      const driver = this.agents.find((item) => item.id === this.agent)?.driver ?? this.agent;
      row.append(check, modelMark(model, driver), text);
      if (index < 9) {
        const key = document.createElement("kbd");
        key.className = "bridge-model-key";
        key.textContent = `Ctrl+${index + 1}`;
        row.appendChild(key);
      }
      row.addEventListener("click", () => this.choose({ ...this.selection, model: model.value }));
      list.appendChild(row);
    });
  }

  private drawReasoning(): HTMLElement {
    const column = document.createElement("div");
    column.className = "bridge-reasoning";
    const head = document.createElement("div");
    head.className = "bridge-head";
    head.textContent = "Reasoning";
    column.appendChild(head);
    const model = this.models.find((item) => item.value === this.selection.model) ?? this.models[0];
    const levels = model?.efforts ?? [];
    const list = document.createElement("div");
    list.className = "bridge-levels";
    list.setAttribute("role", "radiogroup");
    list.setAttribute("aria-label", "Reasoning");
    column.appendChild(list);
    if (!levels.length) {
      const p = document.createElement("p");
      p.className = "bridge-note";
      p.textContent = model ? "This model has no reasoning levels." : "Pick a model first.";
      list.appendChild(p);
    }
    const level = (value: string | null, label: string, tag?: string) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "bridge-level";
      const on = this.selection.effort === value;
      row.classList.toggle("active", on);
      row.setAttribute("role", "radio");
      row.setAttribute("aria-checked", String(on));
      const name = document.createElement("span");
      name.textContent = label;
      row.appendChild(name);
      if (tag) {
        const small = document.createElement("span");
        small.className = "bridge-level-tag";
        small.textContent = tag;
        row.appendChild(small);
      }
      if (on) row.appendChild(icon("check", 14));
      row.addEventListener("click", () => this.choose({ ...this.selection, effort: value }));
      list.appendChild(row);
    };
    if (levels.length) {
      level(null, "Default", "agent's own");
      for (const value of levels) level(value, effortName(value), value === "ultrathink" ? "in the prompt" : undefined);
    }
    if (model) {
      const foot = document.createElement("div");
      foot.className = "bridge-reasoning-model";
      foot.textContent = model.label.replace(/\s*\(recommended\)\s*$/i, "");
      column.appendChild(foot);
    }
    return column;
  }

  private drawFoot(): HTMLElement {
    const foot = document.createElement("div");
    foot.className = "bridge-foot";
    const model = this.models.find((item) => item.value === this.selection.model) ?? this.models[0];
    const pill = document.createElement("div");
    pill.className = "bridge-speed";
    pill.setAttribute("role", "radiogroup");
    pill.setAttribute("aria-label", "Speed");
    const speed = (fast: boolean, label: string) => {
      const button = document.createElement("button");
      button.type = "button";
      const on = this.selection.fast === fast;
      button.classList.toggle("active", on);
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(on));
      button.textContent = label;
      if (fast && !model?.fast) {
        button.disabled = true;
        button.title = "This model has no Fast mode";
      }
      button.addEventListener("click", () => this.choose({ ...this.selection, fast }));
      pill.appendChild(button);
    };
    speed(false, "Standard");
    speed(true, "Fast");
    const agent = this.agents.find((item) => item.id === this.agent);
    const note = document.createElement("span");
    note.className = "bridge-foot-note";
    const piHint = (agent?.driver ?? agent?.id) === "pi" ? " · Plan locks tools; Ask/Auto run tools directly" : "";
    note.textContent = agent
      ? `${agent.name}${agent.version ? ` ${agent.version.replace(/\s*\(.*\)$/, "")}` : ""} · your own sign-in${piHint}`
      : "";
    const manage = document.createElement("button");
    manage.type = "button";
    manage.className = "bridge-foot-manage";
    manage.append(icon("sliders", 13), document.createTextNode("Providers"));
    manage.addEventListener("click", () => {
      this.close();
      this.hooks.manage();
    });
    foot.append(pill, note);
    const noCompare = new Set(["antigravity", "gemini"]);
    const currentDriver = agent?.driver ?? agent?.id ?? "";
    const others = noCompare.has(currentDriver)
      ? []
      : this.agents.filter((item) => {
          const otherDriver = item.driver ?? item.id;
          return (
            item.id !== this.agent &&
            otherDriver !== currentDriver &&
            !noCompare.has(otherDriver)
          );
        });
    if (others.length) foot.appendChild(this.drawCompare(others));
    foot.appendChild(manage);
    return foot;
  }

  /** "Compare": the next message also goes to another agent, in a chat beside this one. */
  private drawCompare(others: BridgeAgent[]): HTMLElement {
    const twin = others.find((item) => item.id === this.compare);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bridge-foot-manage bridge-foot-compare";
    button.classList.toggle("active", !!twin);
    button.setAttribute("aria-haspopup", "menu");
    button.title = "Send the next message to a second agent too, side by side";
    button.append(icon("panel", 13), document.createTextNode(twin ? `Compare: ${twin.name}` : "Compare"));
    button.addEventListener("click", () => {
      this.close();
      const pill = this.node.getBoundingClientRect();
      showRichMenu(
        pill.left,
        pill.top - 6,
        [
          ...others.map((other) => ({
            label: other.id === this.compare ? `${other.name} (on)` : other.name,
            icon: "panel",
            run: () => this.hooks.compare(other.id === this.compare ? null : other.id)
          })),
          ...(twin ? [{ label: "Stop comparing", icon: "x", run: () => this.hooks.compare(null) }] : [])
        ],
        "Compare with",
        true,
        this.node
      );
    });
    return button;
  }
}
