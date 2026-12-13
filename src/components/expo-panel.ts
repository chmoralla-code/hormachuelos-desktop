import { listen } from "@tauri-apps/api/event";
import QRCode from "qrcode";
import { api, type ExpoStatus } from "../ipc";

type ExpoEvent =
  | { kind: "line"; text: string }
  | { kind: "url"; url: string }
  | { kind: "exit"; code: number | null };

/**
 * Run on phone: Expo's dev server, started by the app, with the QR code Expo
 * Go scans. The AI never starts it - a hidden shell cannot show the code - so
 * this costs no tokens and needs no other editor.
 */
export class ExpoPanel {
  private overlay: HTMLDivElement | null = null;
  private canvas!: HTMLCanvasElement;
  private urlText!: HTMLElement;
  private stateText!: HTMLElement;
  private logBox!: HTMLPreElement;
  private startBtn!: HTMLButtonElement;
  private stopBtn!: HTMLButtonElement;
  private copyBtn!: HTMLButtonElement;
  private tunnelBox!: HTMLInputElement;
  private project: string | null = null;
  private status: ExpoStatus = { running: false, url: null, tunnel: false, root: null, log: [] };

  constructor() {
    void listen<ExpoEvent>("expo", (event) => this.onEvent(event.payload));
  }

  /** The project Run on phone would start in. */
  setProject(path: string | null) {
    this.project = path;
  }

  async open() {
    if (this.overlay) return;
    this.build();
    try {
      this.status = await api.expoStatus();
    } catch {
      /* fresh status stays */
    }
    this.paint();
  }

  private close() {
    this.overlay?.remove();
    this.overlay = null;
    document.removeEventListener("keydown", this.onKey, true);
  }

  private onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    }
  };

  private build() {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    const modal = document.createElement("div");
    modal.className = "modal confirm-modal expo-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Run on phone");

    const title = document.createElement("div");
    title.className = "confirm-title";
    title.textContent = "Run on phone";

    const steps = document.createElement("ol");
    steps.className = "expo-steps";
    for (const text of [
      "Install Expo Go on your phone (Play Store or App Store).",
      "Click Start, then scan the code: Expo Go on Android, the Camera app on iPhone.",
      "Keep chatting - every change you ask for reloads on your phone by itself.",
    ]) {
      const item = document.createElement("li");
      item.textContent = text;
      steps.appendChild(item);
    }

    const body = document.createElement("div");
    body.className = "expo-body";
    this.canvas = document.createElement("canvas");
    this.canvas.className = "expo-qr";
    this.canvas.width = 220;
    this.canvas.height = 220;
    const side = document.createElement("div");
    side.className = "expo-side";
    this.stateText = document.createElement("p");
    this.stateText.className = "expo-state";
    this.urlText = document.createElement("code");
    this.urlText.className = "expo-url";
    this.copyBtn = document.createElement("button");
    this.copyBtn.className = "btn secondary";
    this.copyBtn.textContent = "Copy link";
    this.copyBtn.addEventListener("click", () => {
      if (!this.status.url) return;
      void navigator.clipboard.writeText(this.status.url).then(() => {
        this.copyBtn.textContent = "Copied";
        window.setTimeout(() => (this.copyBtn.textContent = "Copy link"), 1200);
      });
    });
    const tunnel = document.createElement("label");
    tunnel.className = "expo-tunnel";
    this.tunnelBox = document.createElement("input");
    this.tunnelBox.type = "checkbox";
    tunnel.append(this.tunnelBox, " My phone is not on the same Wi-Fi (slower, uses a tunnel)");
    const hint = document.createElement("p");
    hint.className = "expo-hint";
    hint.textContent =
      "The first time, Windows may ask to allow Node.js on your network - click Allow, or the phone cannot connect. While it runs, anyone on the same Wi-Fi (or with the tunnel link) can load this project's code.";
    side.append(this.stateText, this.urlText, this.copyBtn, tunnel, hint);
    body.append(this.canvas, side);

    this.logBox = document.createElement("pre");
    this.logBox.className = "expo-log";

    const actions = document.createElement("div");
    actions.className = "modal-actions";
    const closeBtn = document.createElement("button");
    closeBtn.className = "btn secondary";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => this.close());
    this.stopBtn = document.createElement("button");
    this.stopBtn.className = "btn secondary";
    this.stopBtn.textContent = "Stop";
    this.stopBtn.addEventListener("click", () => void this.stop());
    this.startBtn = document.createElement("button");
    this.startBtn.className = "btn primary";
    this.startBtn.textContent = "Start";
    this.startBtn.addEventListener("click", () => void this.start());
    actions.append(closeBtn, this.stopBtn, this.startBtn);

    modal.append(title, steps, body, this.logBox, actions);
    overlay.appendChild(modal);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) this.close();
    });
    document.body.appendChild(overlay);
    document.addEventListener("keydown", this.onKey, true);
    this.overlay = overlay;
  }

  private async start() {
    if (!this.project) {
      this.stateText.textContent = "Open your Expo project first.";
      return;
    }
    this.startBtn.disabled = true;
    this.status = { running: true, url: null, tunnel: this.tunnelBox.checked, root: this.project, log: [] };
    this.paint();
    try {
      await api.expoStart(this.project, this.tunnelBox.checked);
    } catch (error) {
      this.status = { ...this.status, running: false };
      this.paint();
      this.stateText.textContent = String(error);
    }
  }

  private async stop() {
    await api.expoStop().catch(() => {});
    this.status = { running: false, url: null, tunnel: false, root: null, log: this.status.log };
    this.paint();
  }

  private onEvent(event: ExpoEvent) {
    if (event.kind === "line") {
      this.status.log = [...this.status.log.slice(-299), event.text];
    } else if (event.kind === "url") {
      this.status.url = event.url;
    } else {
      this.status = { ...this.status, running: false, url: null };
      this.status.log = [...this.status.log, `Expo stopped${event.code === null ? "" : ` (exit code ${event.code})`}.`];
    }
    if (this.overlay) this.paint();
  }

  private paint() {
    if (!this.overlay) return;
    const { running, url, log } = this.status;
    this.startBtn.hidden = running;
    this.startBtn.disabled = false;
    this.stopBtn.hidden = !running;
    this.tunnelBox.disabled = running;
    if (running) this.tunnelBox.checked = this.status.tunnel;
    this.copyBtn.hidden = !url;
    this.urlText.textContent = url ?? "";
    this.stateText.textContent = !running
      ? "Not running."
      : url
        ? "Ready - scan the code with your phone."
        : this.status.tunnel
          ? "Starting the tunnel… this can take a minute."
          : "Starting… the first start can take a minute.";
    const context = this.canvas.getContext("2d");
    if (url) {
      void QRCode.toCanvas(this.canvas, url, { width: 220, margin: 1 });
    } else if (context) {
      context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.canvas.classList.toggle("empty", !url);
    this.logBox.textContent = log.slice(-60).join("\n");
    this.logBox.hidden = log.length === 0;
    this.logBox.scrollTop = this.logBox.scrollHeight;
  }
}
