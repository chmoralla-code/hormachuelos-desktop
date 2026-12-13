import { BridgeProvidersView } from "./bridge-providers";
import type { ResetCardResult, ResetCards } from "../cloud";
import { api, type ApprovalLevel, type ReplyLength } from "../ipc";
import { confirmAction } from "./confirm";
import {
  CUSTOM_ADD_ID,
  orderedConnectProviders,
  POPULAR_CONNECT_IDS,
  setCustomConnectProviders,
  type ConnectProviderDef
} from "./connect-registry";
import { CONTROL_ASKER, CONTROL_ASKING, CONTROL_CONSENT, CONTROL_SIGN, HAS_DESKTOP_CONTROL, IS_WINDOWS, learnControl, STOP_KEY, SYSTEM_NAME } from "../platform";
import { setVoiceOver, VOICE_CHANGE, voiceOverOn } from "./cu-captions";
import type { CustomizePanel } from "./customize";
import { motionOn, setMotion, setToolIcons, toolIconsOn } from "./effects";
import { icon } from "./icons";
import { diagramsOn, setDiagramsOn } from "./markdown";
import { connectedModelOptions, contextLabel, HOUSE_PROVIDER } from "./models";
import { APPROVALS } from "./mode-picker";
import { providerMark } from "./provider-logos";
import { makeBackup, readBackup, type BackupSettings } from "./settings-backup";
import { buildColorPicker, setThemeColor, themeColor } from "./theme-color";
import { buildTextStylePicker } from "./text-style";
import { buildPickerStylePicker } from "./picker-style";
import { helperChoice, helperSave } from "./swarm-command";
import {
  getDictationSettings,
  GLOBAL_HOTKEYS,
  updateDictationSettings
} from "./dictation-settings";
import { chooseMicrophone, chosenMicrophone, listMicrophones } from "./dictation";
import { chatZoom, setChatZoom } from "./zoom";
import "./settings-panel.css";

/** The extension's page in the Chrome Web Store (chrome.rs STORE_URL). */
const CHROME_STORE_URL = "https://chromewebstore.google.com/detail/hormachuelos/diamkehnddfpdnoanahhhffojpjobipg";

/** The looks the header's theme button cycles through. */
export type ThemeName = "light" | "gray" | "dark";

/** What the account section shows. */
export interface AccountSummary {
  signedIn: boolean;
  email: string | null;
  /** "Lite", "Max 5x", "Free trial" ... or null without a plan. */
  plan: string | null;
  /** "Ends Oct 30" or similar, when the plan or trial has an end. */
  ends: string | null;
}

/** What the Settings window needs from the app around it. */
export interface SettingsHooks {
  theme: () => ThemeName;
  setTheme: (theme: ThemeName) => void;
  approval: () => ApprovalLevel;
  setApproval: (level: ApprovalLevel) => Promise<void>;
  replyLength: () => ReplyLength;
  setReplyLength: (length: ReplyLength) => Promise<void>;
  /** The Customize content (Skills, Connectors, Mods), drawn inside Settings. */
  customize: CustomizePanel;
  editPersonalMemory: () => Promise<void>;
  /** The open project's name, or null when no project is open. */
  projectName: () => string | null;
  editProjectMemory: () => Promise<void>;
  /** The usage tracker (windows left, tokens per model), shown in Account. */
  usage: () => HTMLElement;
  phoneOn: () => boolean;
  openPhone: () => void;
  account: () => Promise<AccountSummary>;
  /** The usage reset cards the dashboard gave, or null when unknown. */
  resetCards: () => Promise<ResetCards | null>;
  /** Spend one card; the usage panel is current again when this resolves. */
  useResetCard: () => Promise<ResetCardResult>;
  logIn: () => void;
  logOut: () => void;
  version: () => string;
  /** Ask for updates now: the waiting version, or null when this is newest. */
  checkForUpdates: () => Promise<string | null>;
  sendFeedback: () => void;
  /** The welcome tour, again. */
  startTour: () => void;
  openExternal: (url: string) => void;
  /** Opens the Connect screen, on one provider when an id is given; true when a key changed. */
  connectProvider: (provider?: string) => Promise<boolean>;
  /** A key was removed here: the model menu reads its providers again. */
  providersChanged: () => void;
  /** On the Bridge side, Providers lists the coding agents Bridge runs instead of keys. */
  bridgeSide: () => boolean;
  /** A Bridge provider was added, changed or removed: the agent pill reads them again. */
  bridgeProvidersChanged: () => void;
}

type SectionId =
  | "general"
  | "voice"
  | "computer"
  | "permissions"
  | "customize"
  | "providers"
  | "questions"
  | "shortcuts"
  | "memory"
  | "phone"
  | "account"
  | "about";

// `find` lists what each section holds, so the search finds a setting by its
// own name ("dark mode", "voice") and not only by the section's.
const SECTIONS: Array<{ id: SectionId; label: string; icon: string; find: string }> = [
  { id: "general", label: "General", icon: "sun", find: "appearance theme light dark mode system color colour accent tint animations effects motion shimmer tool icons look diagrams mermaid charts flowchart pictures answer reply length short medium long summary detail analogy helpers at once swarm parallel subagents split big job automatic crew" },
  { id: "voice", label: "Voice & mic", icon: "mic", find: "voice mic microphone speech dictation whisper tagalog taglish language filler cleanup vocabulary custom words hotkey shortcut right ctrl global chime gpu webgpu" },
  { id: "computer", label: "Computer use", icon: "pointer", find: "click type screen preview window full potential desktop control apps staying in control ai voice speak out loud speaker mute sound" },
  { id: "permissions", label: "Permissions", icon: "shield", find: "approval level ask before acting auto approve protected folders safety" },
  { id: "customize", label: "Customize", icon: "zap", find: "skills connectors mcp commands modes integrations apps" },
  { id: "providers", label: "Providers", icon: "plusCircle", find: "add providers connect api key keys own key anthropic claude openai gpt gemini google openrouter deepseek command code opencode endpoint disconnect bridge coding agents binary path config folder launch arguments update codex antigravity" },
  { id: "questions", label: "Questions & notifications", icon: "clock", find: "notify notification ask question card alert taskbar flash answering faster task finishes finished done run ended suggested replies suggestions bridge buttons" },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: "terminal", find: "keys hotkeys ctrl alt shift enter esc search rename fork archive zoom text size paste side chat browser" },
  { id: "memory", label: "Memory", icon: "edit", find: "personal memory project memory remember notes instructions" },
  { id: "phone", label: "Phone remote", icon: "phone", find: "mobile pair pairing qr code remote control send tasks watch screen" },
  { id: "account", label: "Account", icon: "user", find: "plan subscription usage limits sign in log in log out sign out billing email" },
  { id: "about", label: "About", icon: "spark", find: "version updates check for updates help send feedback back up backup restore export import settings file move new pc" }
];

/** Lower-case words of a search, ignoring punctuation. */
const searchWords = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether the app announces a waiting question with a system notification. */
const NOTIFY_KEY = "horma.notifyQuestions";

export function questionNotificationsOn(): boolean {
  try {
    return localStorage.getItem(NOTIFY_KEY) !== "off";
  } catch {
    return true;
  }
}

function setQuestionNotifications(on: boolean) {
  try {
    localStorage.setItem(NOTIFY_KEY, on ? "on" : "off");
  } catch {
    /* the choice lasts for this session only */
  }
}

/** Whether the app announces a finished task with a system notification. */
const NOTIFY_DONE_KEY = "horma.notifyDone";

export function runNotificationsOn(): boolean {
  try {
    return localStorage.getItem(NOTIFY_DONE_KEY) !== "off";
  } catch {
    return true;
  }
}

function setRunNotifications(on: boolean) {
  try {
    localStorage.setItem(NOTIFY_DONE_KEY, on ? "on" : "off");
  } catch {
    /* the choice lasts for this session only */
  }
}

/** Whether those notifications come with a short sound. */
const NOTIFY_SOUND_KEY = "horma.notifySound";

export function notifySoundOn(): boolean {
  try {
    return localStorage.getItem(NOTIFY_SOUND_KEY) !== "off";
  } catch {
    return true;
  }
}

function setNotifySound(on: boolean) {
  try {
    localStorage.setItem(NOTIFY_SOUND_KEY, on ? "on" : "off");
  } catch {
    /* the choice lasts for this session only */
  }
}

/**
 * Whether a finished Bridge reply that ends on a question gets suggested
 * answers. Writing them sends the end of that reply and the person's last few
 * messages to a small HORMACHUELOS model, so Bridge has its own switch.
 */
const BRIDGE_SUGGEST_KEY = "horma.bridgeSuggestions";

export function bridgeSuggestionsOn(): boolean {
  try {
    return localStorage.getItem(BRIDGE_SUGGEST_KEY) !== "off";
  } catch {
    return true;
  }
}

function setBridgeSuggestions(on: boolean) {
  try {
    localStorage.setItem(BRIDGE_SUGGEST_KEY, on ? "on" : "off");
  } catch {
    /* the choice lasts for this session only */
  }
}

/**
 * The shortcuts page: the keys, then what they do. Each one is handled where
 * it acts (main.ts, sidebar.ts, chat.ts, zoom.ts, esc-stop.ts and the Chrome
 * extension's manifest); a key added or changed there is added or changed here.
 */
const SHORTCUTS: Array<{ title: string; keys: Array<[keys: string, does: string]> }> = [
  {
    title: "Chat",
    keys: [
      ["Enter", "Send your message"],
      ["Shift + Enter", "Start a new line"],
      ["Ctrl + Enter", "With suggested replies showing: send the first one"],
      ["/", "At the start of a message: show the commands"],
      ["Ctrl + M", "Start or stop microphone dictation"],
      ["Right Ctrl (hold)", "Speak anywhere (here or in any app on Windows)"],
      ["Esc", "Stop the running task"],
      ["Ctrl + Shift + V", "Paste as plain text"],
      ["Ctrl + plus / minus", "Make the chat's text bigger or smaller"],
      ["Ctrl + 0", "Text back to normal size"],
      ["Ctrl + mouse wheel", "The same, over the conversation"]
    ]
  },
  {
    title: "Sessions and workspaces",
    keys: [
      ["Ctrl + K", "Search your chats"],
      ["Ctrl + O", "Open a workspace"],
      ["Ctrl + Alt + G", "Rename the open session"],
      ["Ctrl + Alt + F", "Fork the open session"],
      ["Ctrl + Shift + A", "Archive or unarchive the open session"]
    ]
  },
  {
    title: "Panels",
    keys: [
      ["Ctrl + T", "Open the preview browser"],
      ["Ctrl + Alt + S", "Open a side chat"],
      ["Ctrl + F", "Search here in Settings"]
    ]
  },
  {
    title: "Questions from the AI",
    keys: [
      ["1 - 9", "Pick that option"],
      ["Enter", "Take the recommended option"]
    ]
  },
  {
    title: "In Chrome",
    keys: [["Alt + Shift + H", "Open the HORMACHUELOS side panel (with the extension added)"]]
  }
];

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

function button(label: string, kind: "primary" | "secondary" | "danger" = "secondary") {
  const node = el("button", `btn ${kind}`, label);
  node.type = "button";
  return node;
}

/**
 * Settings: one window, opened from the sidebar, with a section list on the
 * left. It gathers what used to be spread across the app - the look, computer
 * use, the approval level, Customize, memory, phone access, the account and
 * the version - plus Providers, where the user connects their own keys. The
 * old hidden Settings' model, step budget and tool access stay out of sight.
 */
export class SettingsPanel {
  private overlay: HTMLDivElement | null = null;
  private body!: HTMLElement;
  private navButtons = new Map<SectionId, HTMLButtonElement>();
  private current: SectionId = "general";
  private search: HTMLInputElement | null = null;
  private noMatch: HTMLElement | null = null;
  private bridgeProvidersView: BridgeProvidersView | null = null;

  constructor(private hooks: SettingsHooks) {}

  open(section: SectionId = "general") {
    if (this.overlay) {
      void this.show(section);
      return;
    }
    const overlay = el("div", "modal-overlay");
    const modal = el("div", "modal settings-window");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Settings");

    const nav = el("nav", "settings-nav");
    nav.setAttribute("aria-label", "Settings sections");
    nav.appendChild(this.searchBox());
    for (const item of SECTIONS) {
      const entry = el("button", "settings-nav-item");
      entry.type = "button";
      entry.append(icon(item.icon, 15), el("span", "", item.label));
      entry.addEventListener("click", () => void this.show(item.id).then(() => this.markHit()));
      nav.appendChild(entry);
      this.navButtons.set(item.id, entry);
    }
    this.noMatch = el("p", "settings-search-empty", "No settings match.");
    this.noMatch.hidden = true;
    nav.appendChild(this.noMatch);

    const main = el("div", "settings-main");
    this.body = el("div", "settings-body");
    main.appendChild(this.body);

    // A title bar across the top - "Settings" and the close button - over the
    // section list and the page.
    const header = el("div", "settings-header");
    const close = el("button", "icon-btn settings-close");
    close.type = "button";
    close.title = "Close";
    close.setAttribute("aria-label", "Close settings");
    close.appendChild(icon("x", 16));
    close.addEventListener("click", () => this.close());
    header.append(el("h2", "settings-heading", "Settings"), close);
    const frame = el("div", "settings-frame");
    frame.append(nav, main);

    modal.append(header, frame);
    overlay.appendChild(modal);
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) this.close();
    });
    document.body.appendChild(overlay);
    document.addEventListener("keydown", this.onKey, true);
    this.overlay = overlay;
    void this.show(section).then(() => this.navButtons.get(this.current)?.focus());
  }

  close() {
    if (!this.overlay) return;
    this.bridgeProvidersView?.dispose();
    this.bridgeProvidersView = null;
    this.hooks.customize.unmount();
    this.overlay.remove();
    this.overlay = null;
    this.navButtons.clear();
    this.search = null;
    this.noMatch = null;
    document.removeEventListener("keydown", this.onKey, true);
  }

  /** The search field above the section list. */
  private searchBox(): HTMLElement {
    const box = el("label", "settings-search");
    const input = el("input");
    input.type = "search";
    input.placeholder = "Search settings";
    input.setAttribute("aria-label", "Search settings");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.addEventListener("input", () => this.filter());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        // Enter opens the first section that matches.
        event.preventDefault();
        const first = SECTIONS.find((item) => !this.navButtons.get(item.id)?.hidden);
        if (first) void this.show(first.id).then(() => this.markHit());
      }
    });
    box.append(icon("search", 14), input);
    this.search = input;
    return box;
  }

  /** Shows only the sections whose name or settings hold every word typed. */
  private filter() {
    const words = searchWords(this.search?.value ?? "");
    let shown = 0;
    for (const item of SECTIONS) {
      const haystack = searchWords(`${item.label} ${item.find}`);
      const match = words.every((word) => haystack.some((hay) => hay.startsWith(word)));
      const node = this.navButtons.get(item.id);
      if (node) node.hidden = !match;
      if (match) shown++;
    }
    if (this.noMatch) this.noMatch.hidden = shown > 0;
  }

  /** In the open section, scrolls to and briefly marks the first card that holds the search. */
  private markHit() {
    const words = searchWords(this.search?.value ?? "");
    if (!words.length) return;
    const cards = Array.from(this.body.querySelectorAll<HTMLElement>(".settings-card"));
    const hit = cards.find((card) => {
      const text = searchWords(card.textContent ?? "");
      return words.every((word) => text.some((t) => t.startsWith(word)));
    });
    if (!hit) return;
    hit.scrollIntoView({ block: "nearest", behavior: "smooth" });
    hit.classList.remove("settings-hit");
    void hit.offsetWidth;
    hit.classList.add("settings-hit");
  }

  private onKey = (event: KeyboardEvent) => {
    // Ctrl+F jumps to the search, as in a browser.
    if (this.overlay && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      this.search?.focus();
      this.search?.select();
      return;
    }
    // A dialog opened from here (a memory editor, the phone window) handles
    // its own Escape; only a key meant for Settings itself closes it.
    if (event.key !== "Escape" || !this.overlay) return;
    const top = document.querySelectorAll(".modal-overlay");
    if (top[top.length - 1] !== this.overlay) return;
    event.preventDefault();
    // The first Escape clears a search; the next one closes Settings.
    if (this.search?.value) {
      this.search.value = "";
      this.filter();
      return;
    }
    this.close();
  };

  private async show(section: SectionId) {
    this.current = section;
    for (const [id, node] of this.navButtons) {
      node.classList.toggle("active", id === section);
      node.setAttribute("aria-current", id === section ? "page" : "false");
    }
    this.bridgeProvidersView?.dispose();
    this.bridgeProvidersView = null;
    this.hooks.customize.unmount();
    this.body.textContent = "";
    switch (section) {
      case "general":
        return this.showGeneral();
      case "voice":
        return this.showVoice();
      case "computer":
        return this.showComputer();
      case "permissions":
        return this.showPermissions();
      case "customize":
        return this.showCustomize();
      case "providers":
        return this.showProviders();
      case "questions":
        return this.showQuestions();
      case "shortcuts":
        return this.showShortcuts();
      case "memory":
        return this.showMemory();
      case "phone":
        return this.showPhone();
      case "account":
        return this.showAccount();
      case "about":
        return this.showAbout();
    }
  }

  /** The section's title and its one-line explanation. */
  private head(title: string, lead: string) {
    this.body.appendChild(el("h2", "settings-title", title));
    this.body.appendChild(el("p", "settings-lead", lead));
  }

  /** A titled card holding one group of controls. */
  private card(title?: string, note?: string): HTMLElement {
    const card = el("section", "settings-card");
    if (title) card.appendChild(el("h3", "settings-card-title", title));
    if (note) card.appendChild(el("p", "settings-card-note", note));
    this.body.appendChild(card);
    return card;
  }

  /** One choice in a list of choices, radio-style. */
  private choice(
    name: string,
    label: string,
    hint: string,
    checked: boolean,
    onPick: () => void,
    iconName?: string
  ): HTMLLabelElement {
    const row = el("label", "settings-choice");
    const input = el("input");
    input.type = "radio";
    input.name = name;
    input.checked = checked;
    input.addEventListener("change", () => {
      if (input.checked) onPick();
    });
    const text = el("span", "settings-choice-text");
    const top = el("span", "settings-choice-label");
    if (iconName) top.appendChild(icon(iconName, 14));
    top.appendChild(document.createTextNode(label));
    text.append(top, el("span", "settings-choice-hint", hint));
    row.append(input, text);
    return row;
  }

  /** A switch row: the label and hint on the left, an On/Off switch right. */
  private toggle(label: string, hint: string, on: boolean, onChange: (on: boolean) => void) {
    const row = el("div", "settings-toggle");
    const text = el("div", "settings-toggle-text");
    text.append(el("div", "settings-toggle-label", label), el("div", "settings-choice-hint", hint));
    const sw = el("button", "settings-switch");
    sw.type = "button";
    sw.setAttribute("role", "switch");
    const paint = (value: boolean) => {
      sw.setAttribute("aria-checked", value ? "true" : "false");
      sw.setAttribute("aria-label", `${label}: ${value ? "on" : "off"}`);
    };
    paint(on);
    sw.addEventListener("click", () => {
      const next = sw.getAttribute("aria-checked") !== "true";
      paint(next);
      onChange(next);
    });
    row.append(text, sw);
    return { row, switchButton: sw, paint };
  }

  // ── sections ──────────────────────────────────────────────────────────────

  private showGeneral() {
    this.head("General", "How HORMACHUELOS looks.");
    const card = this.card("Appearance");
    const looks: Array<[ThemeName, string, string, string]> = [
      ["light", "Light", "Bright and clean, the default look", "sun"],
      ["gray", "Gray", "Dark gray, softer than black", "cloud"],
      ["dark", "Dark", "Pure black, easy on the eyes at night", "moon"]
    ];
    const now = this.hooks.theme();
    for (const [id, label, hint, iconName] of looks) {
      card.appendChild(
        this.choice("settings-theme", label, hint, now === id, () => this.hooks.setTheme(id), iconName)
      );
    }

    const fontCard = this.card("Text style", "The typeface for all the app's text. Code keeps its own.");
    fontCard.appendChild(buildTextStylePicker());

    const pickerCard = this.card(
      "Model picker",
      "How the model menu looks. Every style has the same models, search, shortcuts and settings."
    );
    pickerCard.appendChild(buildPickerStylePicker());

    const colorCard = this.card(
      "Theme color",
      "Drag to pick any color, or take a preset. Buttons and highlights wear it, and the whole app takes a soft tint of it."
    );
    colorCard.classList.add("settings-theme-color");
    colorCard.appendChild(buildColorPicker());

    const effects = this.card(
      "Animations & effects",
      "For every AI model. Turn these off for a calmer, plainer chat."
    );
    effects.appendChild(
      this.toggle(
        "Animations",
        "Thinking shimmer, steps sliding in, words typing in, check marks and handwriting",
        motionOn(),
        (on) => setMotion(on)
      ).row
    );
    effects.appendChild(
      this.toggle(
        "Tool icons",
        "The small pictures beside each step the AI takes and each note",
        toolIconsOn(),
        (on) => setToolIcons(on)
      ).row
    );

    const pictures = this.card("Diagrams", "For every AI model. Takes effect from the next reply.");
    const diagrams = this.toggle(
      "Diagrams in replies",
      "Plans, systems and processes drawn as pictures. Off, the AI explains them in words and lists, and any diagram shows as text",
      diagramsOn(),
      (on) => {
        setDiagramsOn(on);
        api.setDiagrams(on).catch(() => {
          setDiagramsOn(!on);
          diagrams.paint(!on);
        });
      }
    );
    pictures.appendChild(diagrams.row);

    const length = this.card(
      "Answer length",
      "How long answers and Done summaries are, for every AI model. Takes effect from the next reply. Saying “more” or “short please” in a message still wins."
    );
    const lengths: Array<[ReplyLength, string, string, string]> = [
      ["short", "Short", "Short but meaningful: the answer and what to do next. Like a friend giving directions: “Left at the church, it's the blue house.”", "zap"],
      ["medium", "Medium", "A little longer: the answer, the why, and the steps. Like a shopkeeper sketching the way on paper: the route, two landmarks, where to stop.", "list"],
      ["long", "Long", "More detailed: sections, examples and things to watch for. Like a full map with the route, the landmarks, a shortcut and the roads to avoid. Uses more of your weekly allowance.", "file"]
    ];
    const lengthStatus = el("p", "settings-status");
    lengthStatus.setAttribute("role", "status");
    let savedLength = this.hooks.replyLength();
    const lengthRows = new Map<ReplyLength, HTMLInputElement>();
    for (const [id, label, hint, iconName] of lengths) {
      const row = this.choice(
        "settings-reply-length",
        label,
        hint,
        savedLength === id,
        () => {
          void this.hooks
            .setReplyLength(id)
            .then(() => {
              savedLength = id;
              lengthStatus.textContent = `${label} - saved.`;
            })
            .catch((error) => {
              // The tick goes back to what is really in force.
              const kept = lengthRows.get(savedLength);
              if (kept) kept.checked = true;
              lengthStatus.textContent = `Could not save that: ${String(error)}`;
            });
        },
        iconName
      );
      lengthRows.set(id, row.querySelector("input")!);
      length.appendChild(row);
    }
    length.appendChild(lengthStatus);

    const helpers = this.card(
      "Helpers at once",
      "When a job splits into many pieces, this many helpers work at the same time. More finish sooner and use your plan faster. Up to 4 on HORMACHUELOS models, 8 on your own key. Not on the free models."
    );
    // "auto" is Automatic: the AI's crew plan decides how many work at once.
    type Size = number | "auto";
    const sizes: Array<[Size, string, string]> = [
      [
        "auto",
        "Automatic",
        "The AI splits big jobs and runs as many helpers at once as the job has pieces, up to your model's most."
      ],
      [0, "Off", "A few helpers at a time, as before"],
      [2, "2 helpers", "A big job splits two ways at once"],
      [4, "4 helpers", "The most on HORMACHUELOS models"],
      [8, "8 helpers", "On your own key only; HORMACHUELOS models stay at 4"]
    ];
    const helperStatus = el("p", "settings-status");
    helperStatus.setAttribute("role", "status");
    let savedSize: Size = 0;
    const sizeRows = new Map<Size, HTMLInputElement>();
    for (const [size, label, hint] of sizes) {
      const row = this.choice("settings-swarm-workers", label, hint, size === savedSize, () => {
        api
          .setSwarmWorkers(...helperSave(size))
          .then(() => {
            savedSize = size;
            helperStatus.textContent = `${label} - saved. Takes effect from the next message.`;
          })
          .catch((error) => {
            // The tick goes back to what is really in force.
            const kept = sizeRows.get(savedSize);
            if (kept) kept.checked = true;
            helperStatus.textContent = `Could not save that: ${String(error)}`;
          });
      });
      sizeRows.set(size, row.querySelector("input")!);
      helpers.appendChild(row);
    }
    helpers.appendChild(helperStatus);
    // The saved size lives in the app's settings file: tick it once it is read.
    void api
      .getSettings()
      .then((settings) => {
        savedSize = helperChoice(settings);
        const row = sizeRows.get(savedSize);
        if (row) row.checked = true;
      })
      .catch(() => {});
  }

  private showComputer() {
    this.head(
      "Computer use",
      "How far the AI can reach when you ask it to click, type and look at the screen."
    );
    if (!HAS_DESKTOP_CONTROL) {
      const card = this.card();
      card.appendChild(
        el(
          "p",
          "settings-card-note",
          `Computer use works inside the preview window. Control of the whole ${SYSTEM_NAME} - your own apps outside HORMACHUELOS - is coming soon on this system.`
        )
      );
      this.chromeCard();
      this.voiceCard();
      this.devicesCard();
      return;
    }
    const card = this.card(
      "Where the AI may click and type",
      "Changes apply to the next step of a running task, too."
    );
    const status = el("p", "settings-status");
    status.setAttribute("role", "status");
    let enabled = false;
    const preview = this.choice(
      "settings-computer",
      "Preview window only",
      "The AI uses the browser inside HORMACHUELOS. Your other apps and files on screen stay out of reach.",
      true,
      () => void apply(false),
      "eye"
    );
    const full = this.choice(
      "settings-computer",
      "Full potential",
      IS_WINDOWS
        ? "The AI can see your screen and use any app on this PC - Chrome, Excel, File Explorer. Windows asks for consent each time the app starts, and the app restarts itself."
        : `The AI can see your screen and use any app on this ${SYSTEM_NAME} - your browser, documents and files. ${CONTROL_CONSENT}`,
      false,
      () => void apply(true),
      "pointer"
    );
    const inputs = [preview, full].map((row) => row.querySelector("input")!);
    const setPicked = (on: boolean) => {
      inputs[0].checked = !on;
      inputs[1].checked = on;
    };
    const lock = (busy: boolean) => {
      inputs.forEach((input) => (input.disabled = busy));
      finish.disabled = busy;
    };
    // Turned on, but Windows' consent was not given at this start: Full
    // potential is already the picked choice, so picking it again would do
    // nothing - this does.
    const finish = button(IS_WINDOWS ? "Ask Windows" : "Try again", "primary");
    finish.addEventListener("click", () => void apply(true, true));
    const finishRow = this.actions(finish);
    finishRow.hidden = true;
    card.append(preview, full, finishRow, status);

    const safety = this.card("Staying in control");
    const signLine = el("p", "settings-bullet", "");
    const stopLine = el("p", "settings-bullet", "");
    // The frame and plain Esc, except on a Linux Wayland desktop, which shows
    // its own sign and names its own key.
    const sayControl = (state?: { stopKey: string | null; sign: string | null }) => {
      if (state) learnControl(state);
      signLine.textContent = `${CONTROL_SIGN}.`;
      stopLine.textContent = `Press ${STOP_KEY} to stop it at once.`;
    };
    sayControl();
    safety.append(
      signLine,
      stopLine,
      el("p", "settings-bullet", "Steps that delete, install or change system settings still follow your Permissions level.")
    );

    const refresh = async () => {
      try {
        const state = await api.fullControlStatus();
        sayControl(state);
        enabled = state.enabled;
        setPicked(enabled);
        finishRow.hidden = !(state.enabled && !state.ready);
        status.textContent = !enabled
          ? "Using the preview window only."
          : state.ready
            ? "Full potential is on."
            : state.missing ??
              "Windows did not give consent at this start, so the AI stays in the preview window - press Ask Windows.";
      } catch (error) {
        status.textContent = `Could not read the computer-use state: ${String(error)}`;
      }
    };

    const apply = async (on: boolean, force = false) => {
      if (on === enabled && !force) return;
      lock(true);
      try {
        if (!on) {
          await api.disableFullControl();
          enabled = false;
          status.textContent = "Back to the preview window only.";
        } else {
          status.textContent = IS_WINDOWS ? "Asking Windows for consent..." : CONTROL_ASKING;
          const result = await api.enableFullControl();
          if (result.status === "on") {
            enabled = true;
            finishRow.hidden = true;
            status.textContent = result.message ?? "Full potential is on.";
            // The desktop may have bound a different key than it was offered.
            void api.fullControlStatus().then(sayControl).catch(() => {});
          } else if (result.status === "restarting") {
            // The app steps aside for its elevated copy; this window is about
            // to close, so nothing else changes here.
            status.textContent = "Restarting with full potential...";
            return;
          } else if (result.status === "declined") {
            status.textContent = "Windows did not give consent, so nothing changed.";
          } else {
            status.textContent = result.message ?? `${CONTROL_ASKER} could not finish that.`;
          }
        }
      } catch (error) {
        status.textContent = `That did not finish: ${String(error)}`;
      }
      setPicked(enabled);
      lock(false);
    };

    void refresh();
    this.chromeCard();
    this.voiceCard();
    this.devicesCard();
  }

  /**
   * The free Chrome extension: with it added, the AI works in the user's own
   * signed-in Chrome. The card points at the Web Store page, since nothing
   * in the app itself can add an extension.
   */
  private chromeCard() {
    const card = this.card(
      "Your own Chrome",
      "Add the free HORMACHUELOS extension and the AI can work in your own Chrome, signed in as you - from the app or from Chrome's side panel."
    );
    const add = button("Add to Chrome", "primary");
    add.addEventListener("click", () => this.hooks.openExternal(CHROME_STORE_URL));
    const learn = button("How it works");
    learn.addEventListener("click", () => this.hooks.openExternal("https://hormachuelos.com/chrome"));
    card.appendChild(this.actions(add, learn));
  }

  /**
   * The AI's voice while it uses the computer. It speaks in the preview window
   * on every system, so the switch is offered on every system too - it used to
   * sit under the captions of the Windows-only full potential, out of reach on
   * a Mac.
   */
  /** Settings > Computer use > Devices: the AI may open and drive the Device
   *  tab's phones (emulators and simulators). Off until turned on. */
  private devicesCard() {
    const card = this.card(
      "Devices",
      "The Device tab in the side panel runs Android emulators and iOS simulators. You can always use them yourself."
    );
    const sw = this.toggle(
      "Let the AI use devices",
      "The AI can start a phone, open it in the Device tab, look at its screen, tap, type and install apps on it, while you watch. Bridge agents (Claude Code, Codex) get the same tools.",
      false,
      (on) => {
        api.setDeviceAi(on).catch(() => sw.paint(!on));
      }
    );
    card.appendChild(sw.row);
    void api
      .getSettings()
      .then((settings) => sw.paint(settings.deviceAi ?? true))
      .catch(() => {});
  }

  private voiceCard() {
    const card = this.card(
      "AI voice",
      HAS_DESKTOP_CONTROL
        ? "While the AI uses the computer - your PC or the preview window - it says out loud what it is doing. With full potential, a caption in the screen's top-right corner shows the same words."
        : "While the AI uses the preview window, it says out loud what it is doing."
    );
    const voice = this.toggle(
      "Speak out loud",
      "Off mutes the AI's voice. While it works, the speaker button in the preview window's toolbar does the same.",
      voiceOverOn(),
      (on) => setVoiceOver(on)
    );
    card.appendChild(voice.row);
    // Muted from the toolbar while this page is open: the switch follows.
    const follow = () => {
      if (!voice.row.isConnected) {
        window.removeEventListener(VOICE_CHANGE, follow);
        return;
      }
      voice.paint(voiceOverOn());
    };
    window.addEventListener(VOICE_CHANGE, follow);
  }

  private showPermissions() {
    this.head(
      "Permissions",
      "How much the AI may do before it stops to ask. The same choice is in the menu beside the chat box."
    );
    const card = this.card("Approval level");
    const status = el("p", "settings-status");
    status.setAttribute("role", "status");
    let saved = this.hooks.approval();
    const rows = new Map<ApprovalLevel, HTMLInputElement>();
    for (const option of APPROVALS) {
      const row = this.choice(
        "settings-approval",
        option.label,
        option.hint,
        saved === option.id,
        () => {
          void this.hooks
            .setApproval(option.id)
            .then(() => {
              saved = option.id;
              status.textContent = `${option.label} - saved.`;
            })
            .catch((error) => {
              // The tick goes back to what is really in force.
              const kept = rows.get(saved);
              if (kept) kept.checked = true;
              status.textContent = `Could not save that: ${String(error)}`;
            });
        },
        option.icon
      );
      rows.set(option.id, row.querySelector("input")!);
      card.appendChild(row);
    }
    card.appendChild(status);
    const folders = this.card(
      "Protected folders",
      "Folders the AI always asks about, whatever the level, are set per project: open a project's menu in the sidebar and choose Protected folders."
    );
    folders.classList.add("settings-card-quiet");
  }

  private showCustomize() {
    this.head("Customize", "Skills the AI can reuse, connectors to your other apps, and your own commands and modes.");
    const host = el("div", "settings-customize");
    this.body.appendChild(host);
    void this.hooks.customize.mount(host, "skills", () => this.close());
  }

  private showQuestions() {
    this.head(
      "Questions & notifications",
      "When the AI needs a decision only you can make, it shows a question card above the chat box."
    );
    const card = this.card();
    const toggle = this.toggle(
      "Notify me when the AI asks a question",
      "If the window is hidden, in the tray, or showing another chat, a system notification says a question is waiting and the taskbar button flashes.",
      questionNotificationsOn(),
      (on) => setQuestionNotifications(on)
    );
    card.appendChild(toggle.row);
    card.appendChild(
      this.toggle(
        "Notify me when a task finishes",
        "If the window is hidden, in the tray, or showing another chat, a system notification says the task is done - or that it stopped with a problem. A task you stop yourself stays quiet.",
        runNotificationsOn(),
        (on) => setRunNotifications(on)
      ).row
    );
    card.appendChild(
      this.toggle(
        "Play a sound with these notifications",
        "A short two-note chime when a question is waiting or a task finishes while you are away from the chat.",
        notifySoundOn(),
        (on) => setNotifySound(on)
      ).row
    );
    card.appendChild(
      this.toggle(
        "Suggested replies in Bridge",
        "When your coding agent ends its reply with a question, a small HORMACHUELOS model reads the end of that reply and your last few messages, and offers 2-3 answers as buttons. Nothing is sent until you click one.",
        bridgeSuggestionsOn(),
        (on) => setBridgeSuggestions(on)
      ).row
    );
    const tips = this.card("Answering faster");
    for (const line of [
      "Press 1-9 to pick an option, or Enter for the recommended one.",
      "Skip lets the AI decide that one and say what it assumed.",
      "Tick “Remember this choice” and future chats won't ask again."
    ]) {
      tips.appendChild(el("p", "settings-bullet", line));
    }
  }

  private showVoice() {
    this.head(
      "Voice & mic",
      "Speak instead of typing — in HORMACHUELOS or in any other app on your computer."
    );
    const settings = getDictationSettings();

    // 1. Automatic voice transcription (multi-tier + auto language)
    const autoCard = this.card(
      "Automatic speech recognition",
      "Speaks English, Tagalog/Filipino, Taglish, and 100+ languages automatically with zero manual switching. Your mic automatically selects the fastest available transcription tier."
    );
    const autoStatus = el("p", "settings-status");
    autoStatus.setAttribute("role", "status");
    autoStatus.textContent = "Auto-detect language & automatic fallback active (switches to HormaOS built-in mic if all cloud tiers are unavailable).";
    autoCard.appendChild(autoStatus);

    // 2. Microphone input device
    const micCard = this.card(
      "Microphone",
      "Choose which microphone listens when you hold or click the mic button."
    );
    const micHost = el("div", "settings-mic-list");
    micCard.appendChild(micHost);
    const renderMics = (mics: { id: string; label: string }[]) => {
      if (!micHost.isConnected) return;
      micHost.textContent = "";
      const chosen = chosenMicrophone();
      const known = !chosen || mics.some((m) => m.id === chosen);
      const options = [{ id: "", label: "System default" }, ...mics];
      for (const option of options) {
        const picked = option.id === chosen || (!known && option.id === "");
        micHost.appendChild(
          this.choice("settings-voice-mic", option.label, "", picked, () => {
            chooseMicrophone(option.id);
            renderMics(mics);
          })
        );
      }
      if (!mics.length || mics.every((m) => /^Microphone \d+$/.test(m.label))) {
        const note = el(
          "p",
          "settings-card-note",
          mics.length
            ? "Device names appear after your first recording."
            : "No microphone found — plug one in or allow microphone access in system settings."
        );
        micHost.appendChild(note);
      }
    };
    renderMics([]);
    void listMicrophones()
      .then((mics) => renderMics(mics))
      .catch(() => {});

    // 3. Smart auto-correction & custom words
    const cleanupCard = this.card(
      "Smart auto-correction & custom words",
      "Automatically fixes misheard words, grammar, punctuation, and spoken self-corrections in your original language."
    );
    cleanupCard.appendChild(
      this.toggle(
        "Smart AI auto-correction",
        "Silently polishes grammar, spelling, and coding/brand terms right after you stop speaking — keeping English, Tagalog, and Taglish intact without translating.",
        settings.smartPolish,
        (on) => updateDictationSettings({ smartPolish: on })
      ).row
    );
    cleanupCard.appendChild(
      this.toggle(
        "Tidy up filler words",
        "Drops English hesitation sounds like “um” and “uh” while keeping Tagalog particles like “eh” and doubled words intact.",
        settings.cleanFillers,
        (on) => updateDictationSettings({ cleanFillers: on })
      ).row
    );

    const vocabLabel = el("label", "settings-voice-label", "Custom words & spoken shortcuts");
    const vocabHint = el(
      "p",
      "settings-card-note",
      'One per line. Add brand names like "HORMACHUELOS" or replacements like "horma chelos => HORMACHUELOS".'
    );
    const vocabBox = document.createElement("textarea");
    vocabBox.className = "settings-voice-textarea";
    vocabBox.rows = 4;
    vocabBox.placeholder = "HORMACHUELOS\nPinoyBoosting\nNext.js\nhorma chelos => HORMACHUELOS";
    vocabBox.value = settings.customVocab;
    const vocabStatus = el("p", "settings-status");
    let saveTimer = 0;
    vocabBox.addEventListener("input", () => {
      window.clearTimeout(saveTimer);
      vocabStatus.textContent = "Saving...";
      saveTimer = window.setTimeout(() => {
        updateDictationSettings({ customVocab: vocabBox.value });
        vocabStatus.textContent = "Saved.";
      }, 250);
    });
    vocabBox.addEventListener("blur", () => {
      window.clearTimeout(saveTimer);
      updateDictationSettings({ customVocab: vocabBox.value });
      vocabStatus.textContent = "Saved.";
    });
    cleanupCard.append(vocabLabel, vocabHint, vocabBox, vocabStatus);

    // 4. Global hold-to-talk shortcut: only Windows has the key watcher.
    if (!IS_WINDOWS) return;
    const hotkeyCard = this.card(
      "Talk in any app (Windows shortcut)",
      HAS_DESKTOP_CONTROL
        ? "Hold your shortcut while another app is open (Chrome, VS Code, Notepad) and let go to type clean text straight into it."
        : "Shortcut works inside the HORMACHUELOS window."
    );
    for (const preset of GLOBAL_HOTKEYS) {
      hotkeyCard.appendChild(
        this.choice(
          "settings-voice-hotkey",
          preset.label,
          preset.hint,
          settings.globalHotkey === preset.id,
          () => updateDictationSettings({ globalHotkey: preset.id })
        )
      );
    }
    hotkeyCard.appendChild(
      this.toggle(
        "Play a soft chime when shortcut starts and stops",
        "Helpful when talking while another app is in front.",
        settings.chime,
        (on) => updateDictationSettings({ chime: on })
      ).row
    );
  }

  private showShortcuts() {
    this.head("Keyboard shortcuts", "Keys that work anywhere in the app, unless a text box is using them.");
    for (const group of SHORTCUTS) {
      const card = this.card(group.title);
      const list = el("dl", "settings-facts settings-keys");
      for (const [keys, does] of group.keys) list.append(el("dt", "", keys), el("dd", "", does));
      card.appendChild(list);
    }
  }

  private showMemory() {
    this.head(
      "Memory",
      "Notes the AI reads at the start of every chat, so it doesn't have to relearn you or your project."
    );
    const personal = this.card(
      "Personal memory",
      "About you and how you like to work - read in every chat and every project. The AI adds to it when you say “remember this for all projects”."
    );
    const editPersonal = button("Edit personal memory");
    editPersonal.addEventListener("click", () => void this.hooks.editPersonalMemory());
    personal.appendChild(this.actions(editPersonal));

    const name = this.hooks.projectName();
    const project = this.card(
      "Project memory",
      name
        ? `Facts about “${name}”, read in every chat in that project. The AI adds to it when you say “remember…”.`
        : "Open a project to see and edit what the AI remembers about it."
    );
    const editProject = button(name ? `Edit memory for ${name}` : "No project open");
    editProject.disabled = !name;
    editProject.addEventListener("click", () => void this.hooks.editProjectMemory());
    project.appendChild(this.actions(editProject));
  }

  private showPhone() {
    this.head(
      "Phone remote",
      "Send tasks, answer the AI's questions and watch this computer's screen from your phone."
    );
    const on = this.hooks.phoneOn();
    const card = this.card();
    const state = el("p", "settings-state");
    state.append(
      el("span", `settings-dot ${on ? "on" : ""}`),
      document.createTextNode(on ? "Phone access is on" : "Phone access is off")
    );
    card.appendChild(state);
    card.appendChild(
      el(
        "p",
        "settings-card-note",
        on
          ? "Paired phones can reach this computer while HORMACHUELOS is running. Anything that writes, runs or deletes still needs a click here at the desk."
          : "Turn it on, then scan the pairing code with your phone's camera and open hormachuelos.com/app."
      )
    );
    const manage = button(on ? "Manage phones" : "Set up phone access", on ? "secondary" : "primary");
    manage.addEventListener("click", () => {
      this.close();
      this.hooks.openPhone();
    });
    card.appendChild(this.actions(manage));
  }

  private async showAccount() {
    this.head("Account", "Your HORMACHUELOS account and plan.");
    const card = this.card();
    const loading = el("p", "settings-card-note", "Loading...");
    card.appendChild(loading);
    let info: AccountSummary;
    try {
      info = await this.hooks.account();
    } catch {
      info = { signedIn: false, email: null, plan: null, ends: null };
    }
    if (this.current !== "account") return;
    loading.remove();
    if (!info.signedIn) {
      card.appendChild(el("p", "settings-card-note", "You're not logged in. Log in to use your plan on this computer."));
      const login = button("Log in", "primary");
      login.addEventListener("click", () => {
        this.close();
        this.hooks.logIn();
      });
      card.appendChild(this.actions(login));
      return;
    }
    // Who you are and your plan, in one header: the initial, the email, the plan.
    card.classList.add("settings-profile");
    const profile = el("div", "settings-profile-head");
    const initial = (info.email ?? "?").trim().charAt(0).toUpperCase() || "?";
    profile.appendChild(el("div", "settings-avatar", initial));
    const who = el("div", "settings-profile-text");
    who.appendChild(el("div", "settings-profile-email", info.email ?? "-"));
    const planLine = el("div", "settings-profile-plan");
    planLine.appendChild(el("span", info.plan ? "settings-plan-badge" : "settings-plan-badge none", info.plan ?? "No plan yet"));
    if (info.ends) planLine.appendChild(el("span", "settings-profile-ends", info.ends));
    who.appendChild(planLine);
    profile.appendChild(who);
    card.appendChild(profile);

    const manage = button(info.plan ? "Manage plan" : "Choose a plan", info.plan ? "secondary" : "primary");
    manage.addEventListener("click", () => this.hooks.openExternal("https://hormachuelos.com/account"));
    const devices = button("Signed-in computers");
    devices.title = "Opens your account page - the Devices tab lists and signs out the computers on this account";
    devices.addEventListener("click", () => this.hooks.openExternal("https://hormachuelos.com/account"));
    const logout = el("button", "settings-logout", "Log out");
    logout.type = "button";
    logout.addEventListener("click", () => {
      this.close();
      this.hooks.logOut();
    });
    const row = this.actions(manage, devices, logout);
    row.classList.add("settings-profile-actions");
    card.appendChild(row);

    // Cards sit between the account and the meters they clear; shown only
    // once the dashboard has given this account any, and only when it has a
    // 5-hour, daily or weekly limit for a card to clear.
    const cards = this.card();
    cards.classList.add("settings-reset-cards");
    cards.hidden = true;
    const usage = this.card("Usage", "How much of your plan is left, and what each model used this week.");
    usage.classList.add("settings-usage");
    usage.appendChild(this.hooks.usage());
    this.freeModelsCard();
    void this.paintResetCards(cards);
  }

  private freeModelsCard() {
    const card = this.card(
      "Free models",
      "Haiku 5.5 and DeepSeek V4.1 Flash 1017 are free to use every day, on any account."
    );
    const facts = el("dl", "settings-facts settings-free-facts");
    const fact = (term: string, text: string) => facts.append(el("dt", "", term), el("dd", "", text));
    fact(
      "What counts",
      "Only the time the model spends writing its replies. Reading, typing and waiting between messages are free."
    );
    fact(
      "How much",
      "60 minutes a day without a plan. Plans get more, up to 3 hours a day, until March 31, 2027."
    );
    fact(
      "Shared time",
      "Both free models use the same daily time. Switching between them does not add more."
    );
    fact(
      "Per PC",
      "Accounts on the same PC share one day's time, so a second account does not start fresh."
    );
    fact("Resets", "Every midnight, Philippine time. The model menu shows the time left and when it comes back.");
    fact(
      "When it runs out",
      "With a plan, the free models keep answering and count toward your plan's usage like any other model. Without a plan, they wait for the reset."
    );
    fact(
      "Long chats",
      "Long chats are summarized as they grow. A chat that is still too long stops with a note - start a new chat to keep going."
    );
    fact(
      "Daily limits",
      "Up to 30 messages a minute. Free time can also end early on a very busy day, and comes back at the next reset."
    );
    fact("Phone", "Runs you start from your phone use the same free time, and show the same notes when it runs out.");
    card.appendChild(facts);
  }

  /** The reset-cards row: how many are left, and the button that spends one. */
  private async paintResetCards(card: HTMLElement) {
    const cards = await this.hooks.resetCards().catch(() => null);
    if (this.current !== "account" || !card.isConnected) return;
    if (!cards || (cards.available <= 0 && cards.used <= 0)) return;
    card.hidden = false;
    const row = el("div", "settings-cards-row");
    // A plan whose only limit is the month gets the whole month back instead.
    row.title = cards.monthOnly
      ? "A card refills your whole month."
      : "A card clears your 5-hour and daily or weekly meters. Your monthly use stays.";
    const text = el("div", "settings-cards-text");
    const count = el("span", "settings-cards-count");
    const name = el("span", "settings-cards-name", "Reset cards");
    name.prepend(el("span", "settings-cards-emoji", "\u{1F0CF}"));
    text.append(name, count);
    const spend = button("Use one");
    const status = el("p", "settings-status");
    status.setAttribute("role", "status");
    let current = cards.available;
    // Cards last a week from the last gift; the date shows while any are left.
    const expires = cards.expiresAt ? new Date(cards.expiresAt) : null;
    const until = expires
      ? expires.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
      : "";
    const paint = (left: number) => {
      current = left;
      count.textContent = left > 0 && until ? `${left} left - expires ${until}` : `${left} left`;
      spend.hidden = left <= 0;
    };
    paint(cards.available);
    spend.addEventListener("click", async () => {
      const ok = await confirmAction({
        title: "Use a reset card?",
        message: cards.monthOnly
          ? "Your month's use clears now, and you get your whole month back."
          : "Your 5-hour and daily or weekly meters clear now. Monthly use still counts.",
        confirmLabel: "Use one",
        tone: "primary"
      });
      if (!ok) return;
      spend.disabled = true;
      status.textContent = "Clearing...";
      try {
        const result = await this.hooks.useResetCard();
        paint(result.cardsLeft);
        const left =
          result.monthlyRemaining !== null && result.monthlyLimit
            ? ` ${Math.round((result.monthlyRemaining / result.monthlyLimit) * 100)}% of your month left.`
            : "";
        status.textContent = result.monthRefilled ? "Your month is full again." : `Meters cleared.${left}`;
      } catch (error) {
        paint(current);
        status.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        spend.disabled = false;
      }
    });
    row.append(text, spend);
    card.append(row, status);
  }

  private async showProviders() {
    // The Bridge side's providers are the coding agents it runs, set up as in T3 Code.
    if (this.hooks.bridgeSide()) {
      const view = new BridgeProvidersView(() => this.hooks.bridgeProvidersChanged());
      this.bridgeProvidersView = view;
      await view.mount(this.body);
      return;
    }
    this.head(
      "Providers",
      "Connect your own keys. Their models show under Your keys in the model menu, billed by that provider - not your plan."
    );
    const connectedCard = this.card("Connected providers");
    const connectedList = el("div", "settings-provider-list");
    connectedList.appendChild(el("p", "settings-card-note", "Checking..."));
    connectedCard.appendChild(connectedList);
    const popularCard = this.card("Popular providers");
    const popularList = el("div", "settings-provider-list");
    const viewAll = button("View all providers");
    viewAll.addEventListener("click", () => void this.connectThen());
    // A server the list does not have: any OpenAI-compatible one, named by the user.
    const addCustom = button("Custom provider");
    addCustom.prepend(icon("plus", 13));
    addCustom.addEventListener("click", () => void this.connectThen(CUSTOM_ADD_ID));
    const status = el("p", "settings-status");
    status.setAttribute("role", "status");
    popularCard.append(popularList, this.actions(viewAll, addCustom), status);

    // The hand-added providers first, so they list with the rest.
    await api.customProviders().then(setCustomConnectProviders, () => {});
    // One read per provider, in parallel; a failed read counts as not connected.
    const providers = orderedConnectProviders().filter((provider) => provider.id !== CUSTOM_ADD_ID);
    const [account, states] = await Promise.all([
      this.hooks.account().catch(() => null),
      Promise.all(providers.map((provider) => api.apiKeyState(provider.id).catch(() => null)))
    ]);
    if (this.current !== "providers" || !connectedCard.isConnected) return;

    connectedList.textContent = "";
    providers.forEach((provider, index) => {
      const state = states[index];
      const house = provider.id === HOUSE_PROVIDER;
      // Only the user's own key or variable counts. A key the account hands
      // out for a run is the app's plumbing, not something they connected. A
      // provider added by hand is connected by being there: many need no key.
      const custom = Boolean(provider.custom);
      if (house ? !account?.signedIn : !(custom || state?.stored || state?.environment)) return;
      const tag = house ? "Account" : custom ? "Custom" : state?.stored ? "API key" : "Environment";
      const row = this.providerRow(provider, tag, provider.custom?.baseUrl);
      const models = el("div", "settings-provider-models");
      models.hidden = true;
      if (house) {
        const manage = button("Manage");
        manage.title = account?.email ? `Signed in as ${account.email}` : "Signed in";
        manage.addEventListener("click", () => void this.show("account"));
        row.appendChild(manage);
      } else {
        // Every model the key reaches, listed on demand.
        const known = connectedModelOptions().filter((option) => option.provider === provider.id).length;
        const toggle = button(known ? `${known} models` : "Models");
        toggle.setAttribute("aria-expanded", "false");
        toggle.addEventListener("click", () => void this.toggleModels(provider.id, toggle, models));
        row.appendChild(toggle);
        if (custom) {
          const edit = button("Edit");
          edit.addEventListener("click", () => void this.connectThen(provider.id));
          row.appendChild(edit);
        }
        if (custom || state?.stored) {
          const disconnect = button(custom ? "Remove" : "Disconnect");
          disconnect.addEventListener("click", () => void this.disconnect(provider, disconnect, status));
          row.appendChild(disconnect);
        } else {
          row.appendChild(el("span", "settings-provider-hint", `From ${state?.envVar ?? "your environment"}`));
        }
      }
      connectedList.append(row, models);
    });
    if (!connectedList.childElementCount) {
      connectedList.appendChild(el("p", "settings-card-note", "No connected providers"));
    }

    for (const id of POPULAR_CONNECT_IDS) {
      const index = providers.findIndex((provider) => provider.id === id);
      if (index < 0) continue;
      const provider = providers[index];
      const state = states[index];
      const connected = id === HOUSE_PROVIDER ? Boolean(account?.signedIn) : Boolean(state?.stored || state?.environment);
      if (connected) continue;
      const row = this.providerRow(provider, id === HOUSE_PROVIDER ? "Recommended" : undefined, provider.blurb);
      const connect = button("Connect");
      connect.prepend(icon("plus", 13));
      connect.addEventListener("click", () => void this.connectThen(provider.id));
      row.appendChild(connect);
      popularList.appendChild(row);
    }
    if (!popularList.childElementCount) {
      popularList.appendChild(el("p", "settings-card-note", "Every popular provider is connected."));
    }
  }

  /** One provider row: its mark, its name and tag, a line under it, and room for a button. */
  private providerRow(provider: ConnectProviderDef, tag?: string, note?: string): HTMLElement {
    const row = el("div", "settings-provider-row");
    const mark = el("span", "settings-provider-mark");
    const art = providerMark(provider.company || provider.name);
    if (art) mark.innerHTML = art;
    else mark.appendChild(icon("zap", 14));
    const words = el("div", "settings-provider-words");
    const top = el("div", "settings-provider-top");
    top.appendChild(el("span", "settings-provider-name", provider.name));
    if (tag) top.appendChild(el("span", "settings-provider-tag", tag));
    words.appendChild(top);
    if (note) words.appendChild(el("p", "settings-provider-note", note));
    row.append(mark, words);
    return row;
  }

  /** The Connect screen, on one provider or the whole list; this page redraws after. */
  private async connectThen(provider?: string) {
    await this.hooks.connectProvider(provider).catch(() => false);
    if (this.overlay && this.current === "providers") void this.show("providers");
  }

  /** A connected provider's models, fetched afresh each time the list opens. */
  private async toggleModels(provider: string, toggle: HTMLButtonElement, box: HTMLElement) {
    if (!box.hidden) {
      box.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      return;
    }
    box.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    box.textContent = "";
    box.appendChild(el("p", "settings-card-note", "Asking the provider for its models..."));
    try {
      const models = await api.providerModels(provider);
      box.textContent = "";
      toggle.textContent = `${models.length} models`;
      if (!models.length) {
        box.appendChild(el("p", "settings-card-note", "It lists no models yet."));
        return;
      }
      for (const model of models) {
        const row = el("div", "settings-provider-model");
        row.appendChild(el("span", "settings-provider-model-name", model.label));
        if (model.id !== model.label) row.appendChild(el("span", "settings-provider-model-id", model.id));
        const context = contextLabel(model.context);
        if (context) row.appendChild(el("span", "settings-provider-model-context", context));
        box.appendChild(row);
      }
    } catch (error) {
      box.textContent = "";
      box.appendChild(
        el("p", "settings-card-note", `Could not list its models: ${error instanceof Error ? error.message : String(error)}`)
      );
    }
  }

  /**
   * Removes the key saved on this PC; a variable in the environment stays. A
   * provider added by hand goes whole, with its key.
   */
  private async disconnect(provider: ConnectProviderDef, trigger: HTMLButtonElement, status: HTMLElement) {
    const custom = Boolean(provider.custom);
    const ok = await confirmAction({
      title: `${custom ? "Remove" : "Disconnect"} ${provider.name}?`,
      message: custom
        ? "It is removed from this PC with its key, and its models leave the model menu."
        : "Its key is removed from this PC, and its models leave the model menu.",
      confirmLabel: custom ? "Remove" : "Disconnect"
    });
    if (!ok) return;
    trigger.disabled = true;
    try {
      if (custom) await api.removeCustomProvider(provider.id);
      else await api.clearApiKey(provider.id);
      this.hooks.providersChanged();
      if (this.current === "providers") void this.show("providers");
    } catch (error) {
      trigger.disabled = false;
      status.textContent = `Could not remove the key: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private showAbout() {
    this.head("About", "HORMACHUELOS - build websites, apps and games from one chat.");
    const card = this.card();
    const facts = el("dl", "settings-facts");
    facts.append(el("dt", "", "Version"), el("dd", "", this.hooks.version() || "-"));
    card.appendChild(facts);
    const status = el("p", "settings-status");
    status.setAttribute("role", "status");
    const check = button("Check for updates", "primary");
    check.addEventListener("click", async () => {
      check.disabled = true;
      status.textContent = "Checking...";
      try {
        const waiting = await this.hooks.checkForUpdates();
        status.textContent = waiting
          ? `Version ${waiting} is ready - use the Update button at the top of the window.`
          : "You have the newest version.";
      } catch (error) {
        status.textContent = `Could not check right now: ${String(error)}`;
      }
      check.disabled = false;
    });
    card.append(this.actions(check), status);

    const help = this.card("Help");
    const tour = button("Take the tour");
    tour.addEventListener("click", () => {
      this.close();
      this.hooks.startTour();
    });
    const feedback = button("Send feedback");
    feedback.addEventListener("click", () => {
      this.close();
      this.hooks.sendFeedback();
    });
    const site = button("Website");
    site.addEventListener("click", () => this.hooks.openExternal("https://hormachuelos.com"));
    const terms = button("Terms");
    terms.addEventListener("click", () => this.hooks.openExternal("https://hormachuelos.com/terms"));
    const privacy = button("Privacy");
    privacy.addEventListener("click", () => this.hooks.openExternal("https://hormachuelos.com/privacy"));
    help.appendChild(this.actions(tour, feedback, site, terms, privacy));
    this.backupCard();
  }

  private backupCard() {
    const card = this.card(
      "Back up settings",
      "Save how the app looks and behaves to a file, and restore it on another PC: theme and color, animations, tool icons, AI voice, diagrams, answer length, notifications and text size. Your account, keys, connectors, approval level, memory and chats are not in the file."
    );
    const status = el("p", "settings-status");
    status.setAttribute("role", "status");
    const save = button("Save to a file");
    save.addEventListener("click", async () => {
      const settings: BackupSettings = {
        theme: this.hooks.theme(),
        themeColor: themeColor(),
        motion: motionOn(),
        toolIcons: toolIconsOn(),
        voice: voiceOverOn(),
        diagrams: diagramsOn(),
        notifyQuestions: questionNotificationsOn(),
        notifyDone: runNotificationsOn(),
        replyLength: this.hooks.replyLength(),
        chatZoom: chatZoom()
      };
      try {
        const saved = await api.saveTextAs(makeBackup(settings, new Date().toISOString()), "hormachuelos-settings.json", "Save settings backup");
        if (saved) status.textContent = `Saved to ${saved}`;
      } catch (error) {
        status.textContent = `Could not save the file: ${String(error)}`;
      }
    });
    const picker = el("input");
    picker.type = "file";
    picker.accept = ".json,application/json";
    picker.hidden = true;
    picker.addEventListener("change", async () => {
      const file = picker.files?.[0];
      picker.value = "";
      if (!file) return;
      try {
        const count = await this.applyBackup(readBackup(await file.text()));
        status.textContent = count > 0 ? `Restored ${count} setting${count === 1 ? "" : "s"}.` : "That backup holds no settings this version knows.";
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
      }
    });
    const restore = button("Restore from a file");
    restore.addEventListener("click", () => picker.click());
    card.append(this.actions(save, restore), picker, status);
  }

  private async applyBackup(settings: BackupSettings): Promise<number> {
    if (settings.theme) this.hooks.setTheme(settings.theme);
    if (settings.themeColor !== undefined) setThemeColor(settings.themeColor, true);
    if (settings.motion !== undefined) setMotion(settings.motion);
    if (settings.toolIcons !== undefined) setToolIcons(settings.toolIcons);
    if (settings.voice !== undefined) setVoiceOver(settings.voice);
    if (settings.notifyQuestions !== undefined) setQuestionNotifications(settings.notifyQuestions);
    if (settings.notifyDone !== undefined) setRunNotifications(settings.notifyDone);
    if (settings.chatZoom !== undefined) setChatZoom(settings.chatZoom);
    // These two live in the app's own settings file: saved there, then here.
    if (settings.diagrams !== undefined) {
      await api.setDiagrams(settings.diagrams);
      setDiagramsOn(settings.diagrams);
    }
    if (settings.replyLength) await this.hooks.setReplyLength(settings.replyLength);
    return Object.keys(settings).length;
  }

  private actions(...buttons: HTMLElement[]): HTMLElement {
    const row = el("div", "settings-actions");
    row.append(...buttons);
    return row;
  }
}
