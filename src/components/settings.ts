import { CONTROL_ASKER, CONTROL_ASKING, HAS_DESKTOP_CONTROL, STOP_KEY, SYSTEM_NAME } from "../platform";
import { api, type Settings } from "../ipc";
import { setVoiceOver, VOICE_CHANGE, voiceOverOn } from "./cu-captions";
import { icon } from "./icons";
import { codePickerShows, DEFAULT_PROVIDER, providerDefinition, PROVIDERS, type ProviderDef } from "./models";
import { helperChoice, helperSave } from "./swarm-command";
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled
} from "@tauri-apps/plugin-autostart";

const CUSTOM_MODEL_OPTION = "__custom__";

export class SettingsModal {
  node: HTMLElement;
  private settings: Settings | null = null;
  private selectedProvider: string = DEFAULT_PROVIDER;
  private modelSelect: HTMLSelectElement;
  private customModelInput: HTMLInputElement;
  private baseUrlInput: HTMLInputElement;
  private keyInput: HTMLInputElement;
  private iterationsInput: HTMLInputElement;
  private askWaitSelect: HTMLSelectElement;
  private swarmSelect: HTMLSelectElement;
  private keyStatus: HTMLElement;
  private testResult: HTMLElement;
  private workspaceInput: HTMLInputElement;
  private keepInTray = true;
  private trayButton: HTMLButtonElement;
  private suggestButton: HTMLButtonElement;
  private promptSuggestions = true;
  private autostart = false;
  private autostartButton: HTMLButtonElement;
  private autostartNote: HTMLElement;
  /** Full-potential computer use: the agent may drive the whole PC. */
  private fullControl = false;
  private controlButton: HTMLButtonElement;
  private controlNote: HTMLElement;
  /** The AI's voice during computer use: on until the user mutes it. */
  private voiceButton: HTMLButtonElement;
  private onClose: () => void;
  private onSettingsSaved: () => void;

  constructor(onClose: () => void, onSettingsSaved: () => void) {
    this.onClose = onClose;
    this.onSettingsSaved = onSettingsSaved;
    this.node = document.createElement("div");
    this.node.className = "modal-overlay hidden";
    const modal = document.createElement("div");
    modal.className = "modal";
    const header = document.createElement("div");
    header.className = "modal-header";
    const title = document.createElement("h2");
    title.textContent = "Settings";
    const closeBtn = document.createElement("button");
    closeBtn.className = "icon-btn";
    closeBtn.appendChild(icon("x", 16));
    closeBtn.addEventListener("click", () => this.close());
    header.appendChild(title);
    header.appendChild(closeBtn);
    modal.appendChild(header);

    const providerRow = document.createElement("div");
    providerRow.className = "provider-cards";
    for (const provider of PROVIDERS) {
      const card = document.createElement("button");
      card.className = "provider-card";
      card.dataset.provider = provider.id;
      const span = document.createElement("span");
      span.textContent = provider.label;
      card.appendChild(span);
      card.addEventListener("click", () => this.selectProvider(provider.id));
      providerRow.appendChild(card);
      }
      modal.appendChild(providerRow);

      const accessLabel = document.createElement("div");
      accessLabel.className = "field-label";
      accessLabel.textContent = "Tool access";
      modal.appendChild(accessLabel);

      // The Workspace / Full PC switch that lived here became the approval
      // levels in the composer's mode menu; this line points there.
      const accessHint = document.createElement("div");
      accessHint.className = "field-hint";
      accessHint.textContent =
        "How much the AI may do before it asks is set in the mode menu under the message box: Ask for approval, Approve for me, or Full access.";
      modal.appendChild(accessHint);

      const workspaceRow = document.createElement("div");
      workspaceRow.className = "field-row";
      const workspaceLabel = document.createElement("label");
      workspaceLabel.textContent = "Fallback workspace folder (used when no project is open)";
      this.workspaceInput = document.createElement("input");
      this.workspaceInput.className = "text-input";
      this.workspaceInput.placeholder = "Leave empty to use Documents\\HORMACHUELOS";
      workspaceRow.appendChild(workspaceLabel);
      workspaceRow.appendChild(this.workspaceInput);
      modal.appendChild(workspaceRow);

      const modelRow = document.createElement("div");
    modelRow.className = "field-row";
    const modelLabel = document.createElement("label");
    modelLabel.textContent = "Model";
    this.modelSelect = document.createElement("select");
    this.modelSelect.className = "text-input";
    this.modelSelect.setAttribute("aria-label", "Model");
    this.modelSelect.addEventListener("change", () => this.updateCustomModelVisibility());
    this.customModelInput = document.createElement("input");
    this.customModelInput.className = "text-input custom-model-input";
    this.customModelInput.placeholder = "Enter a provider model ID";
    modelRow.appendChild(modelLabel);
    modelRow.appendChild(this.modelSelect);
    modelRow.appendChild(this.customModelInput);
    modal.appendChild(modelRow);

    const baseUrlRow = document.createElement("div");
    baseUrlRow.className = "field-row";
    const baseUrlLabel = document.createElement("label");
    baseUrlLabel.textContent = "Base URL (optional, for custom OpenAI-compatible endpoints)";
    this.baseUrlInput = document.createElement("input");
    this.baseUrlInput.className = "text-input";
    baseUrlRow.appendChild(baseUrlLabel);
    baseUrlRow.appendChild(this.baseUrlInput);
    modal.appendChild(baseUrlRow);

    const keyRow = document.createElement("div");
    keyRow.className = "field-row";
    const keyLabel = document.createElement("label");
    keyLabel.textContent = "API key";
    this.keyInput = document.createElement("input");
    this.keyInput.className = "text-input";
    this.keyInput.type = "password";
    this.keyInput.placeholder = "Paste key - stored in Windows Credential Manager";
    keyRow.appendChild(keyLabel);
    keyRow.appendChild(this.keyInput);
    modal.appendChild(keyRow);
    this.keyStatus = document.createElement("div");
    this.keyStatus.className = "key-status";
    modal.appendChild(this.keyStatus);

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const saveKeyBtn = document.createElement("button");
    saveKeyBtn.className = "btn secondary";
    saveKeyBtn.textContent = "Save key";
    saveKeyBtn.addEventListener("click", () => this.saveKey());
    const clearKeyBtn = document.createElement("button");
    clearKeyBtn.className = "btn secondary";
    clearKeyBtn.textContent = "Clear key";
    clearKeyBtn.addEventListener("click", () => this.clearKey());
    const testBtn = document.createElement("button");
    testBtn.className = "btn secondary";
    testBtn.textContent = "Test connection";
    testBtn.addEventListener("click", () => this.test());
    const saveBtn = document.createElement("button");
    saveBtn.className = "btn primary";
    saveBtn.textContent = "Save";
    saveBtn.addEventListener("click", () => this.save());
    actions.appendChild(saveKeyBtn);
    actions.appendChild(clearKeyBtn);
    actions.appendChild(testBtn);
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    this.testResult = document.createElement("div");
    this.testResult.className = "test-result";
    modal.appendChild(this.testResult);

    const iterRow = document.createElement("div");
    iterRow.className = "field-row";
    const iterLabel = document.createElement("label");
    iterLabel.textContent = "Max steps per run (1-1000)";
    this.iterationsInput = document.createElement("input");
    this.iterationsInput.className = "text-input";
    this.iterationsInput.type = "number";
    this.iterationsInput.min = "1";
    this.iterationsInput.max = "1000";
    iterRow.appendChild(iterLabel);
    iterRow.appendChild(this.iterationsInput);
    modal.appendChild(iterRow);

    // How many helpers work at once when the AI splits a big job. Off keeps the
    // app as it was: a few helpers at a time, never more.
    const swarmRow = document.createElement("div");
    swarmRow.className = "field-row";
    const swarmLabel = document.createElement("label");
    swarmLabel.textContent = "Helpers at once";
    this.swarmSelect = document.createElement("select");
    this.swarmSelect.className = "text-input";
    for (const [workers, text] of [
      ["auto", "Automatic"],
      [0, "Off"],
      [2, "2 helpers"],
      [4, "4 helpers"],
      [8, "8 helpers"]
    ] as const) {
      const option = document.createElement("option");
      option.value = String(workers);
      option.textContent = text;
      this.swarmSelect.appendChild(option);
    }
    swarmLabel.htmlFor = "settings-swarm-workers";
    this.swarmSelect.id = "settings-swarm-workers";
    const swarmHint = document.createElement("div");
    swarmHint.className = "field-hint";
    swarmHint.textContent =
      "When a job splits into many pieces, this many helpers work at the same time. More finish sooner and use your plan faster. Up to 4 on HORMACHUELOS models, 8 on your own key.";
    swarmRow.appendChild(swarmLabel);
    swarmRow.appendChild(this.swarmSelect);
    swarmRow.appendChild(swarmHint);
    modal.appendChild(swarmRow);

    // ── questions ──────────────────────────────────────────────────────────
    // What a question from the AI does when nobody answers it. Waiting is the
    // default; the other steps let a long unattended run carry on with the
    // option the AI recommended, and the chat says so.
    const askRow = document.createElement("div");
    askRow.className = "field-row";
    const askLabel = document.createElement("label");
    askLabel.textContent = "If I don't answer a question";
    this.askWaitSelect = document.createElement("select");
    this.askWaitSelect.className = "text-input";
    for (const [minutes, text] of [
      [0, "Keep waiting until I answer"],
      [2, "Use the recommended choice after 2 minutes"],
      [5, "Use the recommended choice after 5 minutes"],
      [10, "Use the recommended choice after 10 minutes"],
      [30, "Use the recommended choice after 30 minutes"]
    ] as const) {
      const option = document.createElement("option");
      option.value = String(minutes);
      option.textContent = text;
      this.askWaitSelect.appendChild(option);
    }
    askLabel.htmlFor = "settings-ask-wait";
    this.askWaitSelect.id = "settings-ask-wait";
    const askHint = document.createElement("div");
    askHint.className = "field-hint";
    askHint.textContent =
      "A question with no recommended choice is left for the AI to decide, and it says what it assumed.";
    askRow.appendChild(askLabel);
    askRow.appendChild(this.askWaitSelect);
    askRow.appendChild(askHint);
    modal.appendChild(askRow);

    // ── background ─────────────────────────────────────────────────────────
    // How the app behaves between runs: whether the close button hides it to
    // the tray (which is what keeps a paired phone connected), and whether
    // Windows starts it at sign-in.
    const backgroundLabel = document.createElement("div");
    backgroundLabel.className = "field-label";
    backgroundLabel.textContent = "Background";
    modal.appendChild(backgroundLabel);

    const trayRow = this.toggleRow(
      "Keep running in the tray",
      "Closing the window hides HORMACHUELOS instead of quitting, so your phone can still reach this PC. Quit it from the tray icon to stop it."
    );
    this.trayButton = trayRow.button;
    this.trayButton.addEventListener("click", () => {
      this.keepInTray = !this.keepInTray;
      this.syncToggle(this.trayButton, this.keepInTray);
    });
    modal.appendChild(trayRow.row);

    const suggestRow = this.toggleRow(
      "Next-step suggestions",
      "After each reply, a grayed-out guess at your next message appears in the box (Tab takes it), or - when the reply ends on a question - 2-3 answers as buttons under the reply. Nothing is sent until you press Enter or click one."
    );
    this.suggestButton = suggestRow.button;
    this.suggestButton.addEventListener("click", () => {
      this.promptSuggestions = !this.promptSuggestions;
      this.syncToggle(this.suggestButton, this.promptSuggestions);
    });
    modal.appendChild(suggestRow.row);

    const autoRow = this.toggleRow(
      "Start with Windows",
      "Opens HORMACHUELOS quietly in the tray when you sign in, so your phone can reach this PC without opening it first."
    );
    this.autostartButton = autoRow.button;
    this.autostartButton.addEventListener("click", () => void this.toggleAutostart());
    modal.appendChild(autoRow.row);

    this.autostartNote = document.createElement("div");
    this.autostartNote.className = "field-hint";
    modal.appendChild(this.autostartNote);

    // ── computer use ────────────────────────────────────────────────────────
    // Full potential is the one setting that reaches outside the software, so
    // it gets its own row: the one-time card answers it on first launch, and
    // this is where it can be turned on or off afterwards.
    const controlLabel = document.createElement("div");
    controlLabel.className = "field-label";
    controlLabel.textContent = "Computer use";
    modal.appendChild(controlLabel);

    const controlRow = this.toggleRow(
      `Full potential (this ${SYSTEM_NAME})`,
      "Lets the agent drive the whole machine: the real pointer, clicks, and typing in your own apps. Off keeps computer use inside the preview window."
    );
    this.controlButton = controlRow.button;
    this.controlButton.addEventListener("click", () => void this.toggleFullControl());
    modal.appendChild(controlRow.row);

    this.controlNote = document.createElement("div");
    this.controlNote.className = "field-hint";
    modal.appendChild(this.controlNote);
    // Driving the real pointer is Windows-only for now: on a Mac or Linux the
    // row says so instead of offering a switch that could not work.
    if (!HAS_DESKTOP_CONTROL) {
      controlRow.row.hidden = true;
      this.controlNote.textContent = `Computer use on the whole ${SYSTEM_NAME} is coming soon. Inside the preview window it works now.`;
    }

    // The AI says out loud what it is doing while it uses the computer, in the
    // preview window on every system; this mutes it.
    const voiceRow = this.toggleRow(
      "AI voice",
      "While the AI uses the computer, it says out loud what it is doing. Off mutes it."
    );
    this.voiceButton = voiceRow.button;
    this.voiceButton.addEventListener("click", () => setVoiceOver(!voiceOverOn()));
    modal.appendChild(voiceRow.row);
    this.syncToggle(this.voiceButton, voiceOverOn());
    window.addEventListener(VOICE_CHANGE, () => this.syncToggle(this.voiceButton, voiceOverOn()));

    this.node.appendChild(modal);
    this.node.addEventListener("click", (e) => {
      if (e.target === this.node) this.close();
    });
    void this.selectProvider(DEFAULT_PROVIDER);
  }

  async open() {
    this.node.classList.remove("hidden");
    this.settings = await api.getSettings();
    await this.selectProvider(this.settings.provider);
    this.setModelValue(this.settings.model);
    this.baseUrlInput.value = this.settings.baseUrl ?? "";
    this.iterationsInput.value = String(this.settings.maxIterations);
    this.workspaceInput.value = this.settings.workspaceDir ?? "";
    this.askWaitSelect.value = String(this.settings.askWaitMinutes ?? 0);
    this.swarmSelect.value = String(helperChoice(this.settings));
    this.keepInTray = this.settings.keepRunningInTray ?? true;
    this.syncToggle(this.trayButton, this.keepInTray);
    this.promptSuggestions = this.settings.promptSuggestions ?? true;
    this.syncToggle(this.suggestButton, this.promptSuggestions);
    this.autostartNote.textContent = "";
    this.autostartNote.classList.remove("error");
    await this.refreshAutostart();
    await this.refreshFullControl();
    await this.refreshKeyStatus();
  }

  close() {
    this.node.classList.add("hidden");
    this.onClose();
  }

  private async selectProvider(id: string) {
    this.selectedProvider = id;
    for (const card of this.node.querySelectorAll<HTMLButtonElement>(".provider-card")) {
      card.classList.toggle("active", card.dataset.provider === id);
    }
    const provider = providerDefinition(id);
    this.populateModelOptions(provider);
    this.setModelValue(provider?.defaultModel ?? "");
    await this.refreshKeyStatus();
  }

  private populateModelOptions(provider: ProviderDef | undefined) {
    this.modelSelect.innerHTML = "";
    // This is the default for the Code side, so the Chat side's names are not on it.
    for (const model of (provider?.models ?? []).filter((entry) => codePickerShows(entry.model))) {
      const option = document.createElement("option");
      option.value = model.model;
      option.textContent = `${model.label} (${model.context} context)`;
      this.modelSelect.appendChild(option);
    }
    const custom = document.createElement("option");
    custom.value = CUSTOM_MODEL_OPTION;
    custom.textContent = "Custom model ID...";
    this.modelSelect.appendChild(custom);
  }

  private setModelValue(model: string) {
    const known = Array.from(this.modelSelect.options).some((option) => option.value === model);
    if (known) {
      this.modelSelect.value = model;
      this.customModelInput.value = "";
    } else {
      this.modelSelect.value = CUSTOM_MODEL_OPTION;
      this.customModelInput.value = model;
    }
    this.updateCustomModelVisibility();
  }

  private updateCustomModelVisibility() {
    this.customModelInput.hidden = this.modelSelect.value !== CUSTOM_MODEL_OPTION;
  }

  private selectedModel(): string {
    return (this.modelSelect.value === CUSTOM_MODEL_OPTION
      ? this.customModelInput.value
      : this.modelSelect.value
    ).trim();
  }

  private async refreshKeyStatus() {
    try {
      const has = await api.getApiKeyStatus(this.selectedProvider);
      this.keyStatus.textContent = has ? "Key saved." : "No key saved yet.";
      this.keyStatus.classList.remove("error");
    } catch (error) {
      this.keyStatus.textContent = `Keyring unavailable: ${String(error)}`;
      this.keyStatus.classList.add("error");
    }
  }


  /** A label, an On/Off button and a hint: one boolean setting in a row. */
  private toggleRow(
    label: string,
    hint: string
  ): { row: HTMLElement; button: HTMLButtonElement } {
    const row = document.createElement("div");
    row.className = "field-row tray-row";
    const head = document.createElement("div");
    head.className = "tray-row-head";
    const name = document.createElement("label");
    name.textContent = label;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn secondary tray-toggle";
    head.appendChild(name);
    head.appendChild(button);
    row.appendChild(head);
    const note = document.createElement("div");
    note.className = "field-hint";
    note.textContent = hint;
    row.appendChild(note);
    return { row, button };
  }

  private syncToggle(button: HTMLButtonElement, on: boolean) {
    button.textContent = on ? "On" : "Off";
    button.classList.toggle("primary", on);
    button.classList.toggle("secondary", !on);
    button.setAttribute("aria-pressed", on ? "true" : "false");
  }

  /**
   * Windows is the source of truth for Start with Windows: the sign-in entry
   * either exists or it does not, so the button mirrors `isEnabled` instead of
   * a stored flag that could drift from the operating system.
   */
  private async refreshAutostart() {
    try {
      this.autostart = await isAutostartEnabled();
    } catch {
      this.autostart = false;
    }
    this.syncToggle(this.autostartButton, this.autostart);
  }

  private async toggleAutostart() {
    const next = !this.autostart;
    this.autostartButton.disabled = true;
    try {
      if (next) await enableAutostart();
      else await disableAutostart();
      this.autostart = next;
      this.autostartNote.textContent = next
        ? "HORMACHUELOS will open quietly in the tray when you sign in."
        : "";
      this.autostartNote.classList.remove("error");
    } catch (error) {
      this.autostartNote.textContent = `Could not update the Windows sign-in entry: ${String(error)}`;
      this.autostartNote.classList.add("error");
    } finally {
      this.autostartButton.disabled = false;
      this.syncToggle(this.autostartButton, this.autostart);
    }
  }

  /**
   * Full potential is on only when the user said so and Windows gave the
   * rights. The quiet line under the row says which half is missing.
   */
  private async refreshFullControl() {
    if (!HAS_DESKTOP_CONTROL) return;
    try {
      const status = await api.fullControlStatus();
      this.fullControl = status.enabled;
      this.syncToggle(this.controlButton, this.fullControl);
      if (!status.enabled) {
        this.controlNote.textContent = "";
        return;
      }
      this.controlNote.textContent = status.ready
        ? `Full potential is on. The sign on screen and ${STOP_KEY} are how a run is stopped.`
        : status.missing ?? `${CONTROL_ASKER} did not give consent at this start: turn it on again to ask.`;
    } catch (error) {
      this.controlNote.textContent = `Could not read the computer-use state: ${String(error)}`;
    }
  }

  /**
   * Turning it on asks Windows once, and the app restarts itself elevated, so
   * the answer can also be "declined" - which changes nothing at all.
   */
  private async toggleFullControl() {
    if (this.fullControl) {
      this.controlButton.disabled = true;
      try {
        await api.disableFullControl();
        this.fullControl = false;
        this.controlNote.textContent = "Computer use is back inside the preview window.";
      } catch (error) {
        this.controlNote.textContent = `Could not turn that off: ${String(error)}`;
      } finally {
        this.controlButton.disabled = false;
        this.syncToggle(this.controlButton, this.fullControl);
      }
      return;
    }
    this.controlButton.disabled = true;
    this.controlNote.textContent = CONTROL_ASKING;
    try {
      const result = await api.enableFullControl();
      if (result.status === "on") {
        this.fullControl = true;
        this.controlNote.textContent = result.message ?? "Full potential is on.";
      } else if (result.status === "restarting") {
        // The app is stepping aside for its elevated copy; this window is
        // about to go, so the button stays as it is.
        this.controlNote.textContent = "Restarting with full potential...";
        return;
      } else if (result.status === "declined") {
        this.controlNote.textContent = `${CONTROL_ASKER} did not give consent, so nothing changed.`;
      } else {
        this.controlNote.textContent = result.message ?? `${CONTROL_ASKER} could not finish that.`;
      }
    } catch (error) {
      this.controlNote.textContent = `${CONTROL_ASKER} could not finish that: ${String(error)}`;
    }
    this.controlButton.disabled = false;
    this.syncToggle(this.controlButton, this.fullControl);
  }

  private async saveKey() {
    const key = this.keyInput.value.trim();
    if (!key) return;
    try {
      await api.saveApiKey(this.selectedProvider, key);
      this.keyInput.value = "";
      await this.refreshKeyStatus();
    } catch (error) {
      this.keyStatus.textContent = `Could not save key: ${String(error)}`;
      this.keyStatus.classList.add("error");
    }
  }

  private async clearKey() {
    try {
      await api.clearApiKey(this.selectedProvider);
      await this.refreshKeyStatus();
    } catch (error) {
      this.keyStatus.textContent = `Could not clear key: ${String(error)}`;
      this.keyStatus.classList.add("error");
    }
  }

  private async test() {
    this.testResult.textContent = "Testing...";
    this.testResult.classList.remove("error");
    try {
      const reply = await api.testConnection(this.selectedModel());
      this.testResult.textContent = `Connected. Model replied: ${reply}`;
    } catch (error) {
      this.testResult.textContent = `Test failed: ${String(error)}`;
      this.testResult.classList.add("error");
    }
  }

  private async save() {
    const model = this.selectedModel();
    if (!model) {
      this.testResult.textContent = "Choose a model first.";
      this.testResult.classList.add("error");
      return;
    }
    try {
      await api.saveSettings({
        provider: this.selectedProvider,
        model,
        baseUrl: this.baseUrlInput.value.trim() || null,
        // A whole number: the setting is a u32, so 2.5 or -5 would fail the whole save.
        maxIterations: Math.min(1000, Math.max(1, Math.round(Number(this.iterationsInput.value) || 500))),
        theme: document.documentElement.dataset["theme"] || "light",
        // Sent as-is (possibly empty) so clearing the field clears the setting.
        workspaceDir: this.workspaceInput.value.trim(),
        keepRunningInTray: this.keepInTray
      });
      await api.setAskWait(Number(this.askWaitSelect.value) || 0);
      await api.setSwarmWorkers(...helperSave(this.swarmSelect.value));
      await api.setPromptSuggestions(this.promptSuggestions);
    } catch (error) {
      this.testResult.textContent = `Could not save settings: ${String(error)}`;
      this.testResult.classList.add("error");
      return;
    }
    this.testResult.classList.remove("error");
    this.close();
    this.onSettingsSaved();
  }
}
