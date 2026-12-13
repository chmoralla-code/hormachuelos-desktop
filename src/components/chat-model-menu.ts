import { icon } from "./icons";
import { CHAT_MODELS, HOUSE_PROVIDER, effortIndexFor, effortLevelsFor, modelLabel, type EffortLevel } from "./models";
import { providerMark } from "./provider-logos";
import { showRichMenu, type RichMenuEntry } from "./rich-menu";
import { DEFAULT_CHAT_EFFORT } from "../side";
import type { ReplyLength } from "../ipc";

/** Both Chat names are credited to the app itself. */
const CHAT_MAKER = "HORMACHUELOS";

/** The line under each name in the menu: what it is for, in plain words. */
const CHAT_MODEL_LINES: Record<string, string> = {
  "hormachuelos-chat": "Quick, everyday answers",
  "hormachuelos-chat-uncensored": "Fewer limits on topics"
};

/** The answer lengths, as Settings words them; the setting is the app's one, for every model. */
const LENGTHS: Array<{ id: ReplyLength; label: string; hint: string }> = [
  { id: "short", label: "Short", hint: "The answer and what to do next" },
  { id: "medium", label: "Medium", hint: "The answer, the why and the steps" },
  { id: "long", label: "Long", hint: "Sections, examples and things to watch for. Uses more of your weekly allowance" }
];

/** The app's answer length (Settings > General), read when the menu opens and saved on a pick. */
export interface ReplyLengthHooks {
  get(): ReplyLength;
  set(length: ReplyLength): Promise<void>;
}

/**
 * The Chat side's model menu: its two names, each with the app's logo and a
 * line on what it is for, the picked name's efforts as one bar under them,
 * and the answer length as another, in the composer where the Code side keeps its picker. It wears the
 * picker's pill (logo, name, effort), so the message box looks the same on
 * both sides; a locked name says why on its second line.
 */
export class ChatModelMenu {
  node: HTMLButtonElement;
  private label: HTMLElement;
  private effortLabel: HTMLElement;
  private onPick: (id: string) => void;
  private onEffort: (level: string) => void;
  private id: string = CHAT_MODELS[0];
  private effort: string = DEFAULT_CHAT_EFFORT;
  private lockReason: (id: string) => string | null = () => null;

  constructor(
    onPick: (id: string) => void,
    onEffort: (level: string) => void,
    private length: ReplyLengthHooks
  ) {
    this.onPick = onPick;
    this.onEffort = onEffort;
    this.node = document.createElement("button");
    this.node.type = "button";
    this.node.className = "model-pill chat-model-menu";
    const mark = document.createElement("span");
    mark.className = "model-pill-mark";
    mark.innerHTML = providerMark(CHAT_MAKER);
    this.label = document.createElement("span");
    this.label.className = "model-pill-name";
    this.effortLabel = document.createElement("span");
    this.effortLabel.className = "model-pill-effort";
    const chevron = icon("chevron", 12);
    chevron.classList.add("model-pill-chevron");
    this.node.append(mark, this.label, this.effortLabel, chevron);
    this.node.addEventListener("click", (event) => {
      event.stopPropagation();
      this.open();
    });
    this.set(this.id, this.lockReason);
  }

  /** The chat's name on the pill, and what locks each name on this account. */
  set(id: string, lockReason: (id: string) => string | null) {
    this.id = id;
    this.lockReason = lockReason;
    this.label.textContent = modelLabel(HOUSE_PROVIDER, id);
    this.sync();
  }

  /** The effort the next Chat reply thinks at, on the pill and lit in the menu. */
  setEffort(level: string) {
    this.effort = level;
    this.sync();
  }

  /** The picked name's own efforts: Low to Max unless the dashboard set its ladder. */
  private levels(): EffortLevel[] {
    return effortLevelsFor({ provider: HOUSE_PROVIDER, model: this.id });
  }

  private picked(levels: EffortLevel[]): EffortLevel | undefined {
    return levels[effortIndexFor(levels, this.effort)];
  }

  private sync() {
    const effort = this.picked(this.levels());
    this.effortLabel.textContent = effort?.label ?? "";
    const name = modelLabel(HOUSE_PROVIDER, this.id);
    const lock = this.lockReason(this.id);
    const said = [name, effort ? `${effort.label} effort` : "", lock ?? ""].filter(Boolean).join(", ");
    this.node.title = said;
    this.node.setAttribute("aria-label", `Model: ${said}`);
  }

  /** The effort bar: one button per level, lit on the picked one. */
  private effortBar(): HTMLElement {
    const levels = this.levels();
    return segmentBar("Effort", levels, this.picked(levels)?.id, (id) => {
      this.onEffort(id);
      return true;
    });
  }

  /** The answer length bar; a pick that does not save lights the length in force again. */
  private lengthBar(): HTMLElement {
    return segmentBar("Answer length", LENGTHS, this.length.get(), (id) =>
      this.length.set(id as ReplyLength).then(
        () => true,
        () => false
      )
    );
  }

  private open() {
    const mark = providerMark(CHAT_MAKER);
    const entries: RichMenuEntry[] = [
      ...CHAT_MODELS.map((id) => ({
        label: modelLabel(HOUSE_PROVIDER, id),
        detail: this.lockReason(id) ?? CHAT_MODEL_LINES[id],
        mark,
        checked: id === this.id,
        run: () => this.onPick(id)
      })),
      { divider: true },
      { heading: "Effort" },
      { node: this.effortBar() },
      { heading: "Answer length" },
      { node: this.lengthBar() }
    ];
    // The pill sits at the bottom of the window, so the menu opens upward
    // from it, as the sidebar's account menu does.
    const rect = this.node.getBoundingClientRect();
    showRichMenu(rect.left, rect.top - 6, entries, "Chat model", true, this.node);
  }
}

/**
 * One choice of a few as a bar of buttons, lit on `lit`. A pick keeps the menu
 * open and lights at once; when `pick` answers false the light goes back.
 */
function segmentBar(
  name: string,
  options: ReadonlyArray<{ id: string; label: string; hint: string }>,
  lit: string | undefined,
  pick: (id: string) => boolean | Promise<boolean>
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "rich-menu-segment";
  bar.setAttribute("role", "radiogroup");
  bar.setAttribute("aria-label", name);
  const light = (on: HTMLButtonElement | undefined) => {
    for (const button of buttons) button.setAttribute("aria-checked", String(button === on));
  };
  const buttons = options.map((option) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(option.id === lit));
    button.title = option.hint;
    button.textContent = option.label;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const was = buttons.find((other) => other.getAttribute("aria-checked") === "true");
      light(button);
      void Promise.resolve(pick(option.id)).then((saved) => {
        if (!saved) light(was);
      });
    });
    return button;
  });
  bar.append(...buttons);
  return bar;
}
