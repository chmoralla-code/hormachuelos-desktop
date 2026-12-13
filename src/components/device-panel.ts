/**
 * The Device tab: a phone in the side panel. Pick an Android emulator or iOS
 * simulator (on this computer or a device host reached over SSH), watch it
 * live, use it with the mouse and keyboard, and press its buttons from the
 * rail on the right. The AI drives the same device with its device tools
 * (src-tauri/src/device), and the tab shows what it does.
 *
 * Android's screen is our own view (device-stream.ts). An iOS simulator shows
 * the device hub's own page in a frame: it has the simulator's stream and
 * input, and it cannot be tested on Windows, so the app does not redo it.
 */
import "./device-panel.css";
import { api, type AndroidSetupStatus, type DeviceConnection, type DeviceHostInfo, type DeviceInfo, type DeviceList } from "../ipc";
import { DeviceStream, type DeviceInput } from "./device-stream";
import { icon } from "./icons";
import type { Frame3D } from "./device-frame3d";

// The 3D view is on until the user turns it off; that choice is remembered.
const KEY_3D = "hormachuelos.device.3d";
function wants3d(): boolean {
  try {
    return localStorage.getItem(KEY_3D) !== "off";
  } catch {
    return true;
  }
}
function remember3d(on: boolean) {
  try {
    localStorage.setItem(KEY_3D, on ? "on" : "off");
  } catch {
    /* keep running if storage is locked down */
  }
}

/** The text sizes the rail cycles through (Android's font scale). */
const TEXT_SIZES = [1, 1.15, 1.3, 0.85];
const LIST_REFRESH_MS = 5000;
/** How often a shown phone is checked for having frozen. */
const WATCH_MS = 15000;

export interface DevicePanelHooks {
  /** The tab's title: the device's name, or "Device" on the picker. */
  onTitle?: (title: string) => void;
  /** The More menu's Close: the tab asks its panel to remove it. */
  onCloseTab?: () => void;
  /** A short message for the person (saved screenshot, a failure). */
  toast?: (text: string) => void;
}

type Toggle = { el: HTMLButtonElement; on: boolean };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function railButton(name: string, label: string, run: () => void): HTMLButtonElement {
  const button = el("button", "dv-rail-btn");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon(name, 17));
  button.addEventListener("click", run);
  return button;
}

/** "2026-12-08 14.03.22", for saved file names. */
function stamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
}

/** Longest recording: the video is held in memory until it is saved. */
const RECORD_LIMIT_MS = 10 * 60 * 1000;

function deviceLine(device: DeviceInfo): string {
  const kind = device.platform === "ios" ? "iOS" : "Android";
  const version = device.version.replace(/^(Android|iOS)\s*/i, "");
  return version ? `${kind} ${version}` : kind;
}

export class DevicePanel {
  readonly el = el("div", "dv");
  private readonly picker = el("div", "dv-picker");
  private readonly view = el("div", "dv-view");
  private readonly stage = el("div", "dv-stage");
  private readonly phone = el("div", "dv-phone");
  private readonly canvas = el("canvas", "dv-canvas");
  private readonly status = el("div", "dv-status");
  private readonly rail = el("div", "dv-rail");
  private readonly drawer = el("div", "dv-drawer");
  private readonly menu = el("div", "dv-menu");
  private readonly placeholder = el("div", "dv-floating-note");
  private stream: DeviceStream | null = null;
  private frame: HTMLIFrameElement | null = null;
  private frame3d: Frame3D | null = null;
  private loading3d = false;
  private list: DeviceList = { hosts: [], devices: [] };
  private current: DeviceInfo | null = null;
  private conn: DeviceConnection | null = null;
  private visible = false;
  // The stream is up or coming up; false once it stopped or failed.
  private live = false;
  private darkSynced = false;
  private refreshTimer = 0;
  private watchTimer = 0;
  private reviving = false;
  private loading = false;
  private textSize = 0;
  private dark: Toggle | null = null;
  private floatBox: HTMLElement | null = null;
  private androidOnly: HTMLElement[] = [];
  private disposed = false;
  private recorder: MediaRecorder | null = null;
  private recordButton: HTMLButtonElement | null = null;
  private setup: AndroidSetupStatus = { state: "idle" };
  private setupBox: HTMLElement | null = null;
  private setupTimer = 0;

  constructor(private readonly hooks: DevicePanelHooks = {}) {
    this.el.append(this.picker, this.view, this.placeholder);
    this.view.hidden = true;
    this.placeholder.hidden = true;
    this.buildView();
    this.renderPicker();
  }

  /** Reconnect a shown device whose screen stopped (the AI opened it again). */
  wake() {
    if (this.current && !this.live) void this.connect();
  }

  /** The device on show, for the panel's "open this device" lookups. */
  showing(): { hostId: string; id: string } | null {
    return this.current ? { hostId: this.current.hostId, id: this.current.id } : null;
  }

  /** The tab came forward or went behind another: the stream runs only while seen. */
  setVisible(on: boolean) {
    if (this.visible === on) return;
    this.visible = on;
    if (on) {
      if (this.current) void this.connect();
      else void this.refresh();
    } else if (!this.floatBox) {
      this.recorder?.stop();
      this.stream?.close();
      window.clearTimeout(this.refreshTimer);
      window.clearTimeout(this.watchTimer);
      }
  }

  /** Show one device: start it first if it is off. */
  async openDevice(hostId: string, deviceId: string) {
    this.closeOverlays();
    let device = this.list.devices.find((d) => d.hostId === hostId && (d.id === deviceId || d.name === deviceId));
    if (!device) {
      await this.refresh(false);
      device = this.list.devices.find((d) => d.hostId === hostId && (d.id === deviceId || d.name === deviceId));
    }
    if (!device) {
      this.hooks.toast?.(`No device ${deviceId} was found.`);
      return;
    }
    if (!device.booted) {
      this.showStatus(`Starting ${device.name}... this can take a minute.`);
      this.showView(device);
      try {
        device = await api.deviceBoot(hostId, device.id);
      } catch (err) {
        this.showStatus(String(err), "Back to devices", () => this.backToPicker());
        return;
      }
    }
    this.showView(device);
    await this.connect(true);
  }

  dispose() {
    this.disposed = true;
    this.recorder?.stop();
    window.clearTimeout(this.refreshTimer);
    window.clearTimeout(this.watchTimer);
    window.clearTimeout(this.setupTimer);
    this.stream?.dispose();
    this.frame3d?.dispose();
    this.floatBox?.remove();
    this.el.remove();
  }

  // -------------------------------------------------------------------------
  // The picker

  private async refresh(render = true) {
    window.clearTimeout(this.refreshTimer);
    if (this.disposed) return;
    if (!this.list.hosts.length && render) this.renderPicker(true);
    this.loading = true;
    try {
      [this.list, this.setup] = await Promise.all([api.deviceList(), api.deviceAndroidSetupStatus().catch(() => this.setup)]);
      if (this.setup.state === "running") this.watchSetup();
    } catch (err) {
      this.list = { hosts: [{ id: "local", label: "This computer", kind: "local", ready: false, error: String(err), platforms: [], canSetup: false }], devices: [] };
    }
    this.loading = false;
    if (render && !this.current) this.renderPicker();
    if (this.visible && !this.current && !this.disposed) {
      this.refreshTimer = window.setTimeout(() => void this.refresh(), LIST_REFRESH_MS);
    }
  }

  private renderPicker(firstLoad = false) {
    this.hooks.onTitle?.("Device");
    const head = el("div", "dv-picker-head");
    head.append(el("h2", "dv-picker-title", "Devices"));
    const lead = el(
      "p",
      "dv-picker-lead",
      "Run an Android emulator or iOS simulator here. Use it with your mouse and keyboard, and the AI can open apps and test them on it."
    );
    head.append(lead);
    const body = el("div", "dv-picker-body");
    if (firstLoad || (this.loading && !this.list.hosts.length)) {
      body.append(el("p", "dv-note", "Getting the device tools ready. The first time takes a minute while they install."));
    }
    for (const host of this.list.hosts) body.append(this.hostSection(host));
    body.append(this.addHostForm());
    this.picker.replaceChildren(head, body);
  }

  private hostSection(host: DeviceHostInfo): HTMLElement {
    const section = el("section", "dv-host");
    const title = el("div", "dv-host-head");
    title.append(icon(host.kind === "local" ? "smartphone" : "globe", 14), el("span", "dv-host-name", host.label));
    if (host.kind === "ssh") {
      const remove = el("button", "dv-link", "Remove");
      remove.type = "button";
      remove.title = `Stop using ${host.label} for devices`;
      remove.addEventListener("click", async () => {
        await api.deviceHostRemove(host.id).catch((err) => this.hooks.toast?.(String(err)));
        void this.refresh();
      });
      title.append(remove);
    }
    section.append(title);
    const offerSetup = host.kind === "local" && (host.canSetup || this.setup.state === "running" || this.setup.state === "failed" || (this.setup.state === "done" && !!this.setup.speedup));
    if (host.error) {
      section.append(el("p", offerSetup ? "dv-note" : "dv-error", host.error));
      if (offerSetup) section.append(this.setupSection());
      return section;
    }
    const devices = this.list.devices.filter((d) => d.hostId === host.id);
    if (!devices.length && offerSetup) {
      section.append(this.setupSection());
      return section;
    }
    if (!devices.length) {
      const hint =
        host.platforms.includes("ios") && host.platforms.includes("android")
          ? "No simulators or emulators yet. Make one in Xcode or Android Studio's Device Manager."
          : "No emulators yet. Make one in Android Studio: Tools > Device Manager > Create device.";
      section.append(el("p", "dv-note", hint));
      return section;
    }
    for (const device of devices) {
      const row = el("div", "dv-row");
      const text = el("div", "dv-row-text");
      text.append(el("span", "dv-row-name", device.name), el("span", "dv-row-meta", deviceLine(device)));
      const dot = el("span", device.booted ? "dv-dot on" : "dv-dot");
      dot.title = device.booted ? "Running" : "Off";
      const go = el("button", "dv-btn", device.booted ? "Open" : "Start");
      go.type = "button";
      go.addEventListener("click", () => void this.openDevice(host.id, device.id));
      row.append(dot, text, go);
      section.append(row);
    }
    if (offerSetup) section.append(this.setupSection());
    return section;
  }

  // -------------------------------------------------------------------------
  // One-click Android: the app downloads the emulator and makes a phone.

  private setupSection(): HTMLElement {
    this.setupBox = el("div", "dv-setup");
    this.paintSetup();
    return this.setupBox;
  }

  private paintSetup() {
    const box = this.setupBox;
    if (!box) return;
    const setup = this.setup;
    if (setup.state === "running") {
      const bar = el("progress", "dv-setup-bar");
      bar.max = 100;
      bar.value = setup.percent;
      box.replaceChildren(el("p", "dv-note", `Setting up Android: ${setup.step}... ${setup.percent}%`), bar, el("p", "dv-note", "You can keep working; this tab can be closed."));
      return;
    }
    if (setup.state === "done" && setup.speedup) {
      const parts: HTMLElement[] = [el("p", "dv-error", setup.speedup)];
      if (setup.canFixSpeedup) {
        const fix = el("button", "dv-btn", "Turn on Windows Hypervisor Platform");
        fix.type = "button";
        fix.addEventListener("click", async () => {
          fix.disabled = true;
          try {
            await api.deviceAndroidSpeedup();
            this.setup = await api.deviceAndroidSetupStatus();
          } catch (err) {
            this.hooks.toast?.(String(err));
          }
          fix.disabled = false;
          this.paintSetup();
        });
        parts.push(fix);
      }
      box.replaceChildren(...parts);
      return;
    }
    const parts: HTMLElement[] = [
      el(
        "p",
        "dv-note",
        "The app can install Google's Android emulator and a ready-made phone (Android 15) for you. It downloads about 3 GB, uses about 6 GB of disk, and takes 10 to 30 minutes."
      ),
    ];
    if (setup.state === "failed") parts.push(el("p", "dv-error", setup.message));
    const row = el("div", "dv-setup-row");
    const go = el("button", "dv-btn", setup.state === "failed" ? "Try again" : "Agree and install");
    go.type = "button";
    go.addEventListener("click", async () => {
      go.disabled = true;
      try {
        await api.deviceAndroidSetup();
        this.setup = { state: "running", percent: 0, step: "Starting" };
        this.paintSetup();
        this.watchSetup();
      } catch (err) {
        go.disabled = false;
        this.hooks.toast?.(String(err));
      }
    });
    const license = el("button", "dv-link", "Android SDK License");
    license.type = "button";
    license.addEventListener("click", () => void api.openExternal("https://developer.android.com/studio/terms"));
    row.append(go, license);
    parts.push(row, el("p", "dv-note", "Installing means you agree to Google's Android SDK License."));
    box.replaceChildren(...parts);
  }

  /** Follow a running setup; list the new phone once it is done. */
  private watchSetup() {
    window.clearTimeout(this.setupTimer);
    this.setupTimer = window.setTimeout(async () => {
      if (this.disposed) return;
      this.setup = await api.deviceAndroidSetupStatus().catch(() => this.setup);
      this.paintSetup();
      if (this.setup.state === "running") this.watchSetup();
      else void this.refresh();
    }, 1000);
  }

  private addHostForm(): HTMLElement {
    const box = el("details", "dv-addhost");
    box.append(el("summary", "", "Add a device host (a Mac for iPhone simulators, or Linux)"));
    const form = el("form", "dv-form");
    const field = (label: string, placeholder: string, type = "text") => {
      const wrap = el("label", "dv-field");
      const input = el("input");
      input.type = type;
      input.placeholder = placeholder;
      input.spellcheck = false;
      wrap.append(el("span", "", label), input);
      form.append(wrap);
      return input;
    };
    const target = field("SSH address", "me@192.168.1.20");
    const label = field("Name (optional)", "My Mac");
    const port = field("Port (optional)", "22", "number");
    const key = field("Key file (optional)", "C:\\Users\\me\\.ssh\\id_ed25519");
    const note = el(
      "p",
      "dv-note",
      "Uses your own ssh and key; passwords are not supported. The host needs Node.js 20+, plus Xcode for iOS or the Android SDK for Android. The app installs its device tools there."
    );
    const add = el("button", "dv-btn", "Add host");
    add.type = "submit";
    form.append(note, add);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      add.disabled = true;
      add.textContent = "Connecting...";
      try {
        const portNumber = Number(port.value);
        const host = await api.deviceHostAdd(
          label.value,
          target.value,
          Number.isInteger(portNumber) && portNumber > 0 ? portNumber : null,
          key.value.trim() || null
        );
        if (host.error) this.hooks.toast?.(`${host.label}: ${host.error}`);
      } catch (err) {
        this.hooks.toast?.(String(err));
      }
      add.disabled = false;
      add.textContent = "Add host";
      void this.refresh();
    });
    box.append(form);
    return box;
  }

  private backToPicker() {
    this.closeOverlays();
    this.recorder?.stop();
    this.stream?.close();
    this.frame3d?.dispose();
    this.frame3d = null;
    this.phone.classList.remove("in-3d");
    this.rail.querySelector('[aria-label="3D view"]')?.classList.remove("active");
    this.frame?.remove();
    this.frame = null;
    window.clearTimeout(this.watchTimer);
    this.current = null;
    this.conn = null;
    this.dock();
    this.view.hidden = true;
    this.picker.hidden = false;
    void this.refresh();
  }

  // -------------------------------------------------------------------------
  // The device

  private buildView() {
    this.phone.append(this.canvas);
    this.stage.append(this.phone, this.status);
    this.status.hidden = true;
    this.stream = new DeviceStream(this.canvas);
    this.stream.onState = (state, detail) => {
      this.live = state === "live" || state === "connecting";
      if (state === "live") {
        this.status.hidden = true;
        if (!this.darkSynced) {
          this.darkSynced = true;
          void this.readDark();
        }
        if (wants3d() && !this.frame3d && !this.loading3d) void this.toggle3d(false);
      }
      else if (state === "connecting") this.showStatus(detail || "Connecting...");
      else if (state === "stopped") this.showStatus(detail || "The device stopped.", "Reconnect", () => void this.connect());
      else this.showStatus(detail || "The screen could not be shown.", "Reconnect", () => void this.connect());
    };
    this.stream.onFrame = () => this.frame3d?.update();

    const send = (message: DeviceInput) => () => this.stream?.send(message);
    const home = railButton("navHome", "Home", send({ type: "home" }));
    const back = railButton("navBack", "Back", send({ type: "back" }));
    const recents = railButton("navRecents", "Recent apps", send({ type: "recents" }));
    const rotate = railButton("rotate", "Rotate", () => void this.rotate());
    const dark = railButton("moon", "Dark mode", () => void this.toggleDark());
    this.dark = { el: dark, on: false };
    const text = railButton("textSize", "Text size", () => void this.cycleText());
    const tools = railButton("sliders", "Device tools", () => this.toggleDrawer());
    const shot = railButton("camera", "Save a screenshot to Downloads", () => void this.screenshot());
    const record = railButton("film", "Record the screen", () => this.toggleRecording());
    this.recordButton = record;
    const more = railButton("more", "More", () => this.toggleMenu());
    const cube = railButton("cube", "3D view", () => void this.toggle3d());
    const swap = railButton("smartphone", "Switch device", () => this.backToPicker());
    const full = railButton("expand", "Full screen", () => void this.toggleFullscreen());
    const gap = () => el("span", "dv-rail-gap");
    this.rail.append(home, back, recents, rotate, gap(), dark, text, tools, shot, record, more, gap(), cube, swap, full);
    this.androidOnly = [home, back, recents, rotate, dark, text, tools, record, cube];
    this.buildDrawer();
    this.buildMenu();
    this.drawer.hidden = true;
    this.menu.hidden = true;
    this.view.append(this.stage, this.rail, this.drawer, this.menu);
    this.wireDrop();
  }

  // -------------------------------------------------------------------------
  // Dropped files: an .apk installs, a picture or video goes to the gallery

  private wireDrop() {
    const wanted = (event: DragEvent) =>
      this.current?.platform === "android" && !!this.conn && !!event.dataTransfer?.types.includes("Files");
    this.stage.addEventListener("dragover", (event) => {
      if (!wanted(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer!.dropEffect = "copy";
      this.stage.classList.add("dv-drop");
    });
    this.stage.addEventListener("dragleave", (event) => {
      if (!this.stage.contains(event.relatedTarget as Node | null)) this.stage.classList.remove("dv-drop");
    });
    this.stage.addEventListener("drop", (event) => {
      this.stage.classList.remove("dv-drop");
      if (!wanted(event)) return;
      event.preventDefault();
      event.stopPropagation();
      for (const file of Array.from(event.dataTransfer!.files)) void this.sendFile(file);
    });
  }

  private async sendFile(file: File) {
    const apk = /\.apk$/i.test(file.name);
    if (!apk && !/^(image|video)\//.test(file.type)) {
      this.hooks.toast?.(`${file.name}: drop an .apk to install it, or a picture or video to add it to the phone.`);
      return;
    }
    this.hooks.toast?.(apk ? `Installing ${file.name}...` : `Adding ${file.name}...`);
    await this.act(apk ? `Installing ${file.name}` : `Adding ${file.name}`, async () => {
      const form = new FormData();
      form.append(apk ? "apk" : "file", file, file.name);
      await this.hub(apk ? "apps/install" : "files/import", form);
      this.hooks.toast?.(apk ? `Installed ${file.name}` : `Added ${file.name} to the phone`);
    });
  }

  // -------------------------------------------------------------------------
  // Screen recording, from the picture the tab already draws

  private toggleRecording() {
    if (this.recorder) {
      this.recorder.stop();
      return;
    }
    const device = this.current;
    if (!device) return;
    const type =
      typeof MediaRecorder === "undefined"
        ? undefined
        : ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) {
      this.hooks.toast?.("This system cannot record video.");
      return;
    }
    const name = `${device.name} ${stamp()}.${type.startsWith("video/mp4") ? "mp4" : "webm"}`;
    const recorder = new MediaRecorder(this.canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 2_500_000 });
    const chunks: Blob[] = [];
    const limit = window.setTimeout(() => {
      this.hooks.toast?.("Recordings stop at 10 minutes.");
      recorder.stop();
    }, RECORD_LIMIT_MS);
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      window.clearTimeout(limit);
      for (const track of recorder.stream.getTracks()) track.stop();
      if (this.recorder === recorder) this.recorder = null;
      this.setRecording(false);
      void this.act("The recording", async () => {
        const bytes = new Uint8Array(await new Blob(chunks, { type }).arrayBuffer());
        // The picture only arrives when the screen changes: a still or starting screen sends none.
        if (!bytes.length) throw new Error("the screen showed nothing new while recording, so there is no video to save.");
        const path = await api.deviceSaveRecording(name, bytes);
        this.hooks.toast?.(`Saved ${path.split(/[\\/]/).pop()} in Downloads`);
      });
    };
    recorder.start(1000);
    this.recorder = recorder;
    this.setRecording(true);
  }

  private setRecording(on: boolean) {
    const button = this.recordButton;
    if (!button) return;
    const label = on ? "Stop recording and save it to Downloads" : "Record the screen";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.classList.toggle("dv-recording", on);
    button.replaceChildren(icon(on ? "stop" : "film", 17));
  }

  private showView(device: DeviceInfo) {
    this.current = device;
    this.picker.hidden = true;
    this.view.hidden = false;
    this.hooks.onTitle?.(device.name);
    window.clearTimeout(this.refreshTimer);
    const ios = device.platform === "ios";
    for (const button of this.androidOnly) button.hidden = ios;
    this.view.classList.toggle("ios", ios);
  }

  private async connect(freshBoot = false) {
    let device = this.current;
    if (!device || this.disposed) return;
    this.darkSynced = false;
    this.showStatus("Connecting...");
    if (!freshBoot && device.platform === "android") {
      // If the emulator dropped or restarted in the background, bring it back
      // before opening scrcpy so "Reconnect" actually recovers it.
      const listed = await api.deviceList(device.hostId).catch(() => null);
      const match = listed?.devices.find(
        (d) => d.hostId === device!.hostId && (d.id === device!.id || d.name === device!.name)
      );
      if (match) {
        device = match;
        if (!device.booted) {
          this.showStatus(`Starting ${device.name}... this can take a minute.`);
          try {
            device = await api.deviceBoot(device.hostId, device.id);
          } catch (err) {
            this.showStatus(String(err), "Reconnect", () => void this.connect());
            return;
          }
        }
        if (this.disposed || !this.current) return;
        this.showView(device);
      }
    }
    try {
      this.conn = await api.deviceConnection(device.hostId);
    } catch (err) {
      this.showStatus(String(err), "Back to devices", () => this.backToPicker());
      return;
    }
    if (device.platform === "ios") {
      this.canvas.hidden = true;
      // The hub lets only http(s) pages frame it: on Mac and Linux the app's
      // page is tauri://, so the simulator gets its own window there.
      if (location.protocol !== "http:" && location.protocol !== "https:") {
        const open = () =>
          void api.deviceOpenWindow(device.hostId, device.id, device.name).catch((err) => this.hooks.toast?.(String(err)));
        this.showStatus(`${device.name} is open in its own window.`, "Show the window", open);
        open();
        return;
      }
      if (!this.frame) {
        this.frame = el("iframe", "dv-hubpage");
        this.frame.title = `${device.name} screen`;
        this.phone.append(this.frame);
      }
      // The hub's own page, signed in with the token; it shows the simulator.
      this.frame.src = `${this.conn.hubUrl}/?token=${encodeURIComponent(this.conn.token)}&device=${encodeURIComponent(device.id)}`;
      this.status.hidden = true;
      return;
    }
    this.canvas.hidden = false;
    this.stream?.connect(this.conn.hubUrl, this.conn.token, device.id);
    this.watchPhone();
  }

  private watchPhone() {
    window.clearTimeout(this.watchTimer);
    const shown = this.current;
    if (this.disposed || !shown || shown.platform !== "android" || shown.hostId !== "local") return;
    this.watchTimer = window.setTimeout(async () => {
      const listed = await api.deviceList(shown.hostId).catch(() => null);
      if (this.disposed || this.current?.id !== shown.id) return;
      const now = listed?.devices.find((d) => d.hostId === shown.hostId && (d.id === shown.id || d.name === shown.name));
      if (now && !now.booted && !this.reviving) {
        this.reviving = true;
        try {
          await this.connect();
        } finally {
          this.reviving = false;
        }
        return;
      }
      this.watchPhone();
    }, WATCH_MS);
  }

  private showStatus(text: string, action?: string, run?: () => void) {
    const line = el("p", "dv-status-text", text);
    this.status.replaceChildren(line);
    if (action && run) {
      const button = el("button", "dv-btn", action);
      button.type = "button";
      button.addEventListener("click", run);
      this.status.append(button);
    }
    this.status.hidden = false;
  }

  /** One call to the hub's Android API for the device on show. */
  private async hub(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<any> {
    const device = this.current;
    const conn = this.conn;
    if (!device || !conn) throw new Error("No device is open.");
    const response = await fetch(`${conn.hubUrl}/vendor/serve-emu/api/${path}${path.includes("?") ? "&" : "?"}device=${encodeURIComponent(device.id)}`, {
      method,
      headers: {
        Authorization: `Bearer ${conn.token}`,
        ...(body === undefined || body instanceof FormData ? {} : { "Content-Type": "application/json" })
      },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body)
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok || value?.ok === false) throw new Error(value?.error || `The device said ${response.status}.`);
    return value;
  }

  private async act(what: string, run: () => Promise<unknown>) {
    try {
      await run();
    } catch (err) {
      this.hooks.toast?.(`${what} did not work: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async rotate() {
    await this.act("Rotate", async () => {
      // An app can turn the screen by itself: read where it is now first.
      const now = await this.hub("orientation").catch(() => null);
      const turns = now?.orientation?.rotation;
      // On auto-rotate the hub names no rotation: the screen's own shape tells.
      const landscape = typeof turns === "number" ? turns % 2 === 1 : this.canvas.width > this.canvas.height;
      await this.hub("orientation", { orientation: landscape ? "portrait" : "landscape" });
    });
  }

  private async readDark() {
    try {
      const value = await this.hub("uimode");
      const night = value?.uiMode?.mode ?? value?.mode ?? value?.night;
      this.setDarkButton(night === "dark" || night === "yes");
    } catch {
      /* the button just starts as light */
    }
  }

  private setDarkButton(on: boolean) {
    if (!this.dark) return;
    this.dark.on = on;
    this.dark.el.classList.toggle("active", on);
    this.dark.el.title = on ? "Light mode" : "Dark mode";
  }

  private async toggleDark() {
    const on = !this.dark?.on;
    await this.act("Dark mode", async () => {
      await this.hub("uimode", { night: on ? "yes" : "no" });
      this.setDarkButton(on);
    });
  }

  private async cycleText() {
    const next = (this.textSize + 1) % TEXT_SIZES.length;
    await this.act("Text size", async () => {
      await this.hub("font-scale", { scale: TEXT_SIZES[next] });
      this.textSize = next;
      this.hooks.toast?.(`Text size ${Math.round(TEXT_SIZES[next] * 100)}%`);
    });
  }

  private async screenshot() {
    const device = this.current;
    if (!device) return;
    await this.act("The screenshot", async () => {
      const path = await api.deviceSaveScreenshot(device.hostId, device.id, `${device.name} ${stamp()}.png`);
      this.hooks.toast?.(`Saved ${path.split(/[\\/]/).pop()} in Downloads`);
    });
  }

  // -------------------------------------------------------------------------
  // Device tools drawer and More menu

  private buildDrawer() {
    const head = el("div", "dv-drawer-head");
    head.append(el("span", "", "Device tools"));
    const close = railButton("x", "Close device tools", () => (this.drawer.hidden = true));
    head.append(close);
    const switchRow = (label: string, path: string, key: string) => {
      const row = el("label", "dv-switch");
      const box = el("input");
      box.type = "checkbox";
      row.append(box, el("span", "", label));
      box.addEventListener("change", () =>
        void this.act(label, async () => {
          await this.hub(path, { enabled: key === "network" ? box.checked : box.checked });
        })
      );
      return { row, box, path, key };
    };
    const motion = switchRow("Reduce motion", "reduce-motion", "reduceMotion");
    const network = switchRow("Wi-Fi and mobile data", "network", "network");
    const sync = async () => {
      for (const item of [motion, network]) {
        try {
          const value = await this.hub(item.path);
          const on = value?.[item.key]?.enabled ?? value?.[item.key] ?? value?.enabled;
          if (typeof on === "boolean") item.box.checked = on;
        } catch {
          /* leave it */
        }
      }
    };
    this.drawer.addEventListener("toggle-open", () => void sync());

    const form = (label: string, fields: Array<[string, string]>, actions: Array<[string, (values: string[]) => Promise<unknown>]>) => {
      const box = el("div", "dv-tool");
      box.append(el("div", "dv-tool-label", label));
      const inputs = fields.map(([placeholder, type]) => {
        const input = el("input");
        input.placeholder = placeholder;
        input.type = type;
        input.spellcheck = false;
        return input;
      });
      const line = el("div", "dv-tool-line");
      line.append(...inputs);
      box.append(line);
      const buttons = el("div", "dv-tool-line");
      for (const [name, run] of actions) {
        const button = el("button", "dv-btn small", name);
        button.type = "button";
        button.addEventListener("click", () => void this.act(name, () => run(inputs.map((i) => i.value.trim()))));
        buttons.append(button);
      }
      box.append(buttons);
      return box;
    };
    const location = form(
      "Location",
      [
        ["Latitude, e.g. 14.5995", "number"],
        ["Longitude, e.g. 120.9842", "number"]
      ],
      [["Set location", ([lat, lon]) => this.hub("location", { latitude: Number(lat), longitude: Number(lon) })]]
    );
    const app = form(
      "App",
      [
        ["Package, e.g. com.android.settings", "text"],
        ["Permission, e.g. android.permission.CAMERA", "text"]
      ],
      [
        ["Launch", ([pkg]) => this.hub("apps/launch", { packageName: pkg })],
        ["Stop", ([pkg]) => this.hub("apps/force-stop", { packageName: pkg })],
        ["Grant", ([pkg, permission]) => this.hub("apps/grant", { packageName: pkg, permission })],
        ["Revoke", ([pkg, permission]) => this.hub("apps/revoke", { packageName: pkg, permission })]
      ]
    );
    const link = form("Open a link", [["https://... or myapp://...", "text"]], [
      [
        "Open",
        ([url]) => {
          if (!/^[a-z][a-z0-9+.-]*:\S+$/i.test(url) || /^(file|javascript):/i.test(url)) throw new Error("Write a full link, like https://example.com.");
          const device = this.current!;
          return api.deviceAgent(device.hostId, device.id, ["open", url]);
        }
      ]
    ]);
    this.drawer.append(head, motion.row, network.row, location, app, link);
  }

  private buildMenu() {
    const item = (label: string, iconName: string, run: () => void) => {
      const button = el("button", "dv-menu-item");
      button.type = "button";
      button.append(icon(iconName, 14), el("span", "", label));
      button.addEventListener("click", () => {
        this.menu.hidden = true;
        run();
      });
      return button;
    };
    const float = item("Float over the chat", "columns", () => (this.floatBox ? this.dock() : this.float()));
    float.classList.add("dv-float-item");
    this.menu.append(
      float,
      item("Close this tab", "x", () => this.hooks.onCloseTab?.()),
      item("Power off the device", "power", () => void this.powerOff())
    );
  }

  private toggleDrawer() {
    this.menu.hidden = true;
    this.drawer.hidden = !this.drawer.hidden;
    if (!this.drawer.hidden) this.drawer.dispatchEvent(new Event("toggle-open"));
  }

  private toggleMenu() {
    this.drawer.hidden = true;
    const label = this.menu.querySelector(".dv-float-item span");
    if (label) label.textContent = this.floatBox ? "Put back in the panel" : "Float over the chat";
    this.menu.hidden = !this.menu.hidden;
  }

  private closeOverlays() {
    this.drawer.hidden = true;
    this.menu.hidden = true;
  }

  private async powerOff() {
    const device = this.current;
    if (!device) return;
    await this.act("Power off", async () => {
      this.stream?.close();
      await api.deviceShutdown(device.hostId, device.id);
      this.backToPicker();
    });
  }

  // -------------------------------------------------------------------------
  // Float, full screen, 3D

  private float() {
    if (this.floatBox) return;
    const box = el("div", "dv-float");
    const bar = el("div", "dv-float-bar");
    bar.append(el("span", "dv-float-name", this.current?.name ?? "Device"));
    bar.append(railButton("panel", "Put back in the panel", () => this.dock()));
    box.append(bar, this.view);
    document.body.append(box);
    this.floatBox = box;
    this.placeholder.replaceChildren(el("p", "dv-note", "This device is floating over the chat."));
    const back = el("button", "dv-btn", "Put it back here");
    back.type = "button";
    back.addEventListener("click", () => this.dock());
    this.placeholder.append(back);
    this.placeholder.hidden = false;
    // Drag the bar to move the box.
    bar.addEventListener("pointerdown", (event) => {
      if ((event.target as HTMLElement).closest("button")) return;
      const start = box.getBoundingClientRect();
      const dx = event.clientX - start.left;
      const dy = event.clientY - start.top;
      bar.setPointerCapture(event.pointerId);
      const move = (e: PointerEvent) => {
        box.style.left = `${Math.max(0, Math.min(window.innerWidth - 80, e.clientX - dx))}px`;
        box.style.top = `${Math.max(0, Math.min(window.innerHeight - 40, e.clientY - dy))}px`;
        box.style.right = "auto";
      };
      const up = () => {
        bar.removeEventListener("pointermove", move);
        bar.removeEventListener("pointerup", up);
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up);
    });
  }

  private dock() {
    if (!this.floatBox) return;
    this.el.insertBefore(this.view, this.placeholder);
    this.floatBox.remove();
    this.floatBox = null;
    this.placeholder.hidden = true;
    if (!this.visible) this.stream?.close();
  }

  private async toggleFullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    else await this.view.requestFullscreen().catch(() => {});
  }

  /** `byUser`: the rail button, whose choice is remembered; false when it opens by itself. */
  private async toggle3d(byUser = true) {
    const cube = this.rail.querySelector<HTMLButtonElement>('[aria-label="3D view"]');
    if (this.frame3d) {
      this.frame3d.dispose();
      this.frame3d = null;
      this.phone.classList.remove("in-3d");
      cube?.classList.remove("active");
      if (byUser) remember3d(false);
      return;
    }
    if (!this.stream || !this.current || this.loading3d) return;
    if (byUser) remember3d(true);
    this.loading3d = true;
    cube?.classList.add("active");
    this.showStatus("Loading the 3D phone...");
    try {
      const { Frame3D } = await import("./device-frame3d");
      const frame = await Frame3D.create(this.phone, this.canvas, this.current.platform, this.stream);
      // Back to the picker (or closed) while it loaded: drop it.
      if (!this.current || this.disposed) {
        frame.dispose();
        cube?.classList.remove("active");
        return;
      }
      this.frame3d = frame;
      this.phone.classList.add("in-3d");
      this.status.hidden = true;
    } catch (err) {
      cube?.classList.remove("active");
      this.showStatus(`The 3D view could not load: ${err instanceof Error ? err.message : String(err)}`, "Close", () => (this.status.hidden = true));
    } finally {
      this.loading3d = false;
    }
  }
}
