// The "Phone access" card: the switch, the pairing code, and the phones.
//
// Everything here is local first. The switch decides whether the PC listens
// and publishes at all; the phone that claims the code shown on this card is
// allowed at once, any other waits for Allow, and Remove takes the permission
// back on the spot.

import QRCode from "qrcode";
import { icon } from "./icons";
import { showToast } from "./toast";
import {
  isDeviceApproved,
  remoteApproveDevice,
  remoteDevices,
  remoteEnabled,
  remoteOpenPairing,
  remotePairingClaimedAt,
  remoteRevokeDevice,
  remoteRunning,
  remoteSetEnabled,
  type RemoteDeviceRow
} from "../remote";
import { phonePreviewAuto, setPhonePreviewAuto } from "../phone-preview";
import { phoneBridgeAllowed, setPhoneBridgeAllowed } from "../phone-bridge";
import {
  phoneControlAllowed,
  phoneControlHandsReady,
  phoneControlLog,
  refreshPhoneControlHands,
  setPhoneControlAllowed,
  type EndReason,
  type LogEntry
} from "../phone-control";

/** How each phone-control session ended, in the history's words. */
const CONTROL_ENDS: Record<EndReason, string> = {
  stopped: "stopped from the phone",
  lost: "the phone lost signal",
  idle: "no taps for 10 minutes",
  escape: "Esc pressed here",
  removed: "the phone was removed",
  "switched-off": "the switch was turned off",
  hands: "full potential was turned off",
  replaced: "started again"
};

/** "Pixel 9 controlled this computer 10:02–10:15 (Esc pressed here)". */
function controlLine(entry: LogEntry, names: Map<string, string>): string {
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const start = new Date(entry.startedAt);
  const day = start.toDateString() === new Date().toDateString() ? "" : `${start.toLocaleDateString()} `;
  const who = names.get(entry.device) || "Phone";
  const why = CONTROL_ENDS[entry.reason] ?? entry.reason;
  return `${who} controlled this computer ${day}${time(entry.startedAt)}–${time(entry.endedAt)} (${why})`;
}

/** What the pairing QR holds: the phone app, with the code after "#pair=". */
export function phonePairLink(code: string): string {
  return `https://hormachuelos.com/app/#pair=${encodeURIComponent(code)}`;
}

export interface PhoneAccessOptions {
  /** After the switch flips, so the app can seed what the phone sees. */
  onEnabledChange?: (enabled: boolean) => void;
  /** Whether closing the window leaves the app running in the tray. */
  keepRunningInTray?: () => boolean;
}

export class PhoneAccessModal {
  node: HTMLElement;
  private body: HTMLElement;
  private closeBtn: HTMLButtonElement;
  private previousFocus: HTMLElement | null = null;
  private options: PhoneAccessOptions;
  private refreshTimer: number | undefined;
  private code: string | null = null;
  /** When the shown code was made: it stops working after 10 minutes. */
  private codeAt = 0;
  /** Bumped by every render, so a slower one that finishes late draws nothing. */
  private renderSeq = 0;
  private lastRenderKey = "";
  private busy = false;
  private note: string | null = null;

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !this.node.classList.contains("hidden")) {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    }
  };

  constructor(options: PhoneAccessOptions = {}) {
    this.options = options;
    this.node = document.createElement("div");
    this.node.className = "modal-overlay hidden";

    const modal = document.createElement("div");
    modal.className = "modal phone-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Phone access");

    const header = document.createElement("div");
    header.className = "modal-header";
    const title = document.createElement("h2");
    title.textContent = "Phone access";
    const closeBtn = document.createElement("button");
    this.closeBtn = closeBtn;
    closeBtn.className = "icon-btn modal-x";
    closeBtn.setAttribute("aria-label", "Close phone access");
    closeBtn.appendChild(icon("x", 16));
    closeBtn.addEventListener("click", () => this.close());
    header.appendChild(title);
    header.appendChild(closeBtn);
    modal.appendChild(header);

    this.body = document.createElement("div");
    modal.appendChild(this.body);

    this.node.appendChild(modal);
    this.node.addEventListener("click", (event) => {
      if (event.target === this.node) this.close();
    });
  }

  open(): void {
    this.previousFocus = document.activeElement as HTMLElement | null;
    this.lastRenderKey = "";
    this.node.classList.remove("hidden");
    document.addEventListener("keydown", this.onKeyDown, true);
    void this.render(true);
    this.closeBtn.focus();
    if (this.refreshTimer === undefined) {
      this.refreshTimer = window.setInterval(() => {
        if (this.busy) return;
        void this.render(false);
      }, 3_000);
    }
  }

  close(): void {
    this.node.classList.add("hidden");
    document.removeEventListener("keydown", this.onKeyDown, true);
    this.lastRenderKey = "";
    if (this.refreshTimer !== undefined) {
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.code = null;
    this.note = null;
    if (this.previousFocus?.isConnected) this.previousFocus.focus();
    this.previousFocus = null;
  }

  private async render(force = false): Promise<void> {
    const seq = ++this.renderSeq;
    const body = this.body;
    if (this.code && Date.now() - this.codeAt > 10 * 60_000) {
      this.code = null;
      this.note = "That code expired. Show a new one.";
    }

    const signedIn = remoteRunning();
    const on = remoteEnabled();
    const tray = Boolean(this.options.keepRunningInTray?.());
    let devices: RemoteDeviceRow[] = [];
    let devicesFailed = false;
    if (signedIn && on) {
      try {
        devices = (await remoteDevices()).filter((device) => !device.revoked_at);
        if (seq !== this.renderSeq) return;
        if (this.code && (await this.allowClaimedPhone(this.code))) {
          devices = (await remoteDevices()).filter((device) => !device.revoked_at);
          if (seq !== this.renderSeq) return;
        }
      } catch {
        if (seq !== this.renderSeq) return;
        devicesFailed = true;
      }
    }

    const renderKey = JSON.stringify({
      signedIn,
      on,
      tray,
      busy: this.busy,
      code: this.code,
      note: this.note,
      devicesFailed,
      devices,
      control: [phoneControlAllowed(), phoneControlHandsReady(), phoneControlLog()]
    });
    if (!force && renderKey === this.lastRenderKey) return;

    const frag = document.createDocumentFragment();
    // The state card: what phone access is, whether it is on, and the switch.
    const status = document.createElement("div");
    status.className = `phone-status ${on ? "on" : "off"}`;
    const badge = document.createElement("span");
    badge.className = "phone-status-icon";
    badge.appendChild(icon("phone", 18));
    const words = document.createElement("div");
    words.className = "phone-status-words";
    const heading = document.createElement("div");
    heading.className = "phone-status-title";
    heading.textContent = on ? "Phone access is on" : "Phone access is off";
    const statusText = document.createElement("div");
    statusText.className = "phone-status-text";
    statusText.textContent = !signedIn
      ? "Log in to use phone access."
      : on
        ? "This PC is reachable from your phone."
        : "Nothing about your chats leaves this PC.";
    words.append(heading, statusText);
    status.append(badge, words);
    frag.appendChild(status);

    if (on && !signedIn) {
      // Sign-in can lapse while the card is open; say so instead of lying.
      this.note = null;
      this.lastRenderKey = renderKey;
      body.replaceChildren(frag);
      return;
    }

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "settings-switch";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", on ? "true" : "false");
    toggle.setAttribute("aria-label", on ? "Turn off phone access" : "Turn on phone access");
    toggle.title = toggle.getAttribute("aria-label") ?? "";
    toggle.disabled = !signedIn || this.busy;
    toggle.addEventListener("click", () => {
      const next = !remoteEnabled();
      remoteSetEnabled(next);
      if (!next) this.code = null;
      this.options.onEnabledChange?.(next);
      void this.render(true);
    });
    status.appendChild(toggle);

    if (this.note) {
      const note = document.createElement("div");
      note.className = "key-status error";
      note.textContent = this.note;
      frag.appendChild(note);
    }

    if (!on) {
      // What turning it on means, as three short points instead of a paragraph.
      const points = document.createElement("ul");
      points.className = "phone-points";
      const facts: Array<[Parameters<typeof icon>[0], string]> = [
        ["chat", "Your phone can send messages to this PC and read the same chats."],
        ["shieldCheck", "Only a phone that scans or types the code shown here can connect."],
        ["stop", "Turning the switch off stops everything at once."],
        ["shieldAlert", "In Full access, an allowed phone can run anything on this PC, just as you can."]
      ];
      for (const [name, text] of facts) {
        const item = document.createElement("li");
        item.appendChild(icon(name, 15));
        const line = document.createElement("span");
        line.textContent = text;
        item.appendChild(line);
        points.appendChild(item);
      }
      frag.appendChild(points);
    }

    if (tray) {
      const trayHint = document.createElement("div");
      trayHint.className = "field-hint phone-footnote";
      trayHint.textContent =
        "Closing the window keeps HORMACHUELOS running in the tray, so this PC stays reachable until you quit it from there.";
      frag.appendChild(trayHint);
    }

    if (!on) {
      this.lastRenderKey = renderKey;
      body.replaceChildren(frag);
      return;
    }

    // The live preview: the phone shows the preview window by itself while
    // the AI uses it. Its own switch, on by default.
    const preview = document.createElement("div");
    preview.className = "phone-status phone-option";
    const previewWords = document.createElement("div");
    previewWords.className = "phone-status-words";
    const previewTitle = document.createElement("div");
    previewTitle.className = "phone-status-title";
    previewTitle.textContent = "Live preview on the phone";
    const previewText = document.createElement("div");
    previewText.className = "phone-status-text";
    previewText.textContent =
      "Your phone shows the preview window by itself while the AI uses it, and can pause the AI or tap the page.";
    previewWords.append(previewTitle, previewText);
    const previewOn = phonePreviewAuto();
    const previewSwitch = document.createElement("button");
    previewSwitch.type = "button";
    previewSwitch.className = "settings-switch";
    previewSwitch.setAttribute("role", "switch");
    previewSwitch.setAttribute("aria-checked", previewOn ? "true" : "false");
    previewSwitch.setAttribute("aria-label", previewOn ? "Turn off the live preview" : "Turn on the live preview");
    previewSwitch.title = previewSwitch.getAttribute("aria-label") ?? "";
    previewSwitch.addEventListener("click", () => {
      setPhonePreviewAuto(!phonePreviewAuto());
      void this.render(true);
    });
    preview.append(previewWords, previewSwitch);
    frag.appendChild(preview);

    // Bridge from the phone: off until turned on here, at the computer.
    const bridge = document.createElement("div");
    bridge.className = "phone-status phone-option";
    const bridgeWords = document.createElement("div");
    bridgeWords.className = "phone-status-words";
    const bridgeTitle = document.createElement("div");
    bridgeTitle.className = "phone-status-title";
    bridgeTitle.textContent = "Bridge messages from my phone";
    const bridgeText = document.createElement("div");
    bridgeText.className = "phone-status-text";
    bridgeText.textContent =
      "Your phone can type into your Bridge chats, start new ones and answer a step that needs your yes, one message per tap - nothing is sent by itself. " +
      "Sign-in stays on this computer. Third-party tools such as OpenCode or Pi stay computer-only: signed in to a Claude " +
      "or Google subscription, outside use can get that account banned.";
    bridgeWords.append(bridgeTitle, bridgeText);
    const bridgeOn = phoneBridgeAllowed();
    const bridgeSwitch = document.createElement("button");
    bridgeSwitch.type = "button";
    bridgeSwitch.className = "settings-switch";
    bridgeSwitch.setAttribute("role", "switch");
    bridgeSwitch.setAttribute("aria-checked", bridgeOn ? "true" : "false");
    bridgeSwitch.setAttribute(
      "aria-label",
      bridgeOn ? "Stop Bridge messages from the phone" : "Allow Bridge messages from the phone"
    );
    bridgeSwitch.title = bridgeSwitch.getAttribute("aria-label") ?? "";
    bridgeSwitch.addEventListener("click", () => {
      setPhoneBridgeAllowed(!phoneBridgeAllowed());
      void this.render(true);
    });
    bridge.append(bridgeWords, bridgeSwitch);
    frag.appendChild(bridge);

    // The whole computer from the phone: off until turned on here, at the computer.
    if (force) void refreshPhoneControlHands();
    const control = document.createElement("div");
    control.className = "phone-status phone-option";
    const controlWords = document.createElement("div");
    controlWords.className = "phone-status-words";
    const controlTitle = document.createElement("div");
    controlTitle.className = "phone-status-title";
    controlTitle.textContent = "Let my phone control this computer";
    const controlText = document.createElement("div");
    controlText.className = "phone-status-text";
    controlText.textContent =
      "Your phone can click, type and scroll anywhere on this computer, as if you sat here. Pressing Esc on this computer stops it at once.";
    controlWords.append(controlTitle, controlText);
    if (!phoneControlHandsReady()) {
      const needs = document.createElement("div");
      needs.className = "phone-status-text";
      needs.textContent = "Needs Computer use full potential, which is off. Turn it on in Settings.";
      controlWords.appendChild(needs);
    }
    const controlOn = phoneControlAllowed();
    const controlSwitch = document.createElement("button");
    controlSwitch.type = "button";
    controlSwitch.className = "settings-switch";
    controlSwitch.setAttribute("role", "switch");
    controlSwitch.setAttribute("aria-checked", controlOn ? "true" : "false");
    controlSwitch.setAttribute(
      "aria-label",
      controlOn ? "Stop the phone from controlling this computer" : "Let the phone control this computer"
    );
    controlSwitch.title = controlSwitch.getAttribute("aria-label") ?? "";
    controlSwitch.addEventListener("click", () => {
      setPhoneControlAllowed(!phoneControlAllowed());
      void this.render(true);
    });
    control.append(controlWords, controlSwitch);
    frag.appendChild(control);

    const history = phoneControlLog().slice(-5).reverse();
    if (history.length > 0) {
      const names = new Map(devices.map((device) => [device.id, device.name]));
      const list = document.createElement("ul");
      list.className = "field-hint phone-footnote";
      list.setAttribute("aria-label", "Recent phone control");
      for (const entry of history) {
        const item = document.createElement("li");
        item.textContent = controlLine(entry, names);
        list.appendChild(item);
      }
      frag.appendChild(list);
    }

    // ── pairing ────────────────────────────────────────────────────────────
    const pairLabel = document.createElement("div");
    pairLabel.className = "field-label";
    pairLabel.textContent = "Pair a phone";
    frag.appendChild(pairLabel);

    if (this.code) {
      // The QR opens the phone app with the code after "#", so it never
      // reaches a server log; the phone still has to be on this account.
      const qr = document.createElement("canvas");
      qr.className = "phone-qr";
      qr.setAttribute("role", "img");
      qr.setAttribute("aria-label", "Pairing QR code");
      void QRCode.toCanvas(qr, phonePairLink(this.code), { width: 184, margin: 2, errorCorrectionLevel: "M" }).catch(
        () => qr.remove()
      );
      frag.appendChild(qr);

      const code = document.createElement("div");
      code.className = "phone-code";
      code.textContent = this.code;
      frag.appendChild(code);

      const hint = document.createElement("div");
      hint.className = "field-hint";
      hint.textContent =
        "Scan the QR code with your phone's camera, or open hormachuelos.com/app on your phone and enter the code. Use the same account on both. The code works for 10 minutes.";
      frag.appendChild(hint);

      const row = document.createElement("div");
      row.className = "modal-actions";
      const copy = document.createElement("button");
      copy.className = "btn secondary";
      copy.textContent = "Copy code";
      copy.addEventListener("click", () => {
        void navigator.clipboard
          ?.writeText(this.code ?? "")
          .then(() => showToast("Copied pairing code"))
          .catch(() => {});
      });
      const another = document.createElement("button");
      another.className = "btn secondary";
      another.textContent = "New code";
      another.disabled = this.busy;
      another.addEventListener("click", () => void this.showCode());
      row.appendChild(copy);
      row.appendChild(another);
      frag.appendChild(row);
    } else {
      const row = document.createElement("div");
      row.className = "modal-actions";
      const show = document.createElement("button");
      show.className = "btn secondary";
      show.textContent = "Show pairing code";
      show.disabled = this.busy;
      show.addEventListener("click", () => void this.showCode());
      row.appendChild(show);
      frag.appendChild(row);
    }

    // ── the phones ─────────────────────────────────────────────────────────
    const devicesLabel = document.createElement("div");
    devicesLabel.className = "field-label";
    devicesLabel.textContent = "Phones";
    frag.appendChild(devicesLabel);

    if (devicesFailed) {
      const hint = document.createElement("div");
      hint.className = "field-hint";
      hint.textContent = "Could not load the phone list. Check the connection.";
      frag.appendChild(hint);
    }

    if (devices.length === 0) {
      const hint = document.createElement("div");
      hint.className = "field-hint";
      hint.textContent = "No phones yet. Show a pairing code to add one.";
      frag.appendChild(hint);
    }

    for (const device of devices) {
      frag.appendChild(this.deviceRow(device));
    }

    this.lastRenderKey = renderKey;
    body.replaceChildren(frag);
  }

  private deviceRow(device: RemoteDeviceRow): HTMLElement {
    const row = document.createElement("div");
    row.className = "phone-device";

    const info = document.createElement("div");
    info.className = "phone-device-info";
    const name = document.createElement("div");
    name.className = "phone-device-name";
    name.textContent = device.name || "Phone";
    const meta = document.createElement("div");
    meta.className = "phone-device-meta";
    const paired = !!device.approved_at && isDeviceApproved(device.id);
    meta.textContent = paired
      ? device.last_seen_at
        ? `Allowed - last used ${this.when(device.last_seen_at)}`
        : "Allowed"
      : device.approved_at
        ? "Allowed in the cloud, but not on this PC any more"
        : "Waiting for you to allow it on this PC";
    info.appendChild(name);
    info.appendChild(meta);
    row.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "phone-device-actions";
    if (!paired) {
      const allow = document.createElement("button");
      allow.className = "btn primary";
      allow.textContent = "Allow";
      allow.disabled = this.busy;
      allow.addEventListener("click", () => void this.approve(device.id, true));
      const deny = document.createElement("button");
      deny.className = "btn secondary";
      deny.textContent = "Deny";
      deny.disabled = this.busy;
      deny.addEventListener("click", () => void this.approve(device.id, false));
      actions.appendChild(allow);
      actions.appendChild(deny);
    } else {
      const remove = document.createElement("button");
      remove.className = "btn secondary";
      remove.textContent = "Remove";
      remove.disabled = this.busy;
      remove.addEventListener("click", () => void this.approve(device.id, false));
      actions.appendChild(remove);
    }
    row.appendChild(actions);
    return row;
  }

  private async showCode(): Promise<void> {
    this.busy = true;
    this.note = null;
    try {
      this.code = await remoteOpenPairing();
      this.codeAt = Date.now();
    } catch (error) {
      this.note = String(error);
    } finally {
      this.busy = false;
      void this.render(true);
    }
  }

  /**
   * The phone that claimed the code on this card is allowed at once: whoever
   * scanned or typed it was looking at this screen. A phone that shows up any
   * other way still waits for Allow. True when a phone was allowed.
   */
  private async allowClaimedPhone(code: string): Promise<boolean> {
    const claimedAt = Date.parse((await remotePairingClaimedAt(code)) ?? "");
    if (!Number.isFinite(claimedAt) || code !== this.code) return false;
    // remote_claim_pairing marks the code and makes the phone's row in one go,
    // so the list read after the mark has the phone in it.
    const devices = (await remoteDevices().catch(() => [] as RemoteDeviceRow[])).filter((device) => !device.revoked_at);
    if (code !== this.code) return false;
    const phone = devices.find(
      (device) => !isDeviceApproved(device.id) && Math.abs(Date.parse(device.created_at) - claimedAt) < 15_000
    );
    this.code = null;
    if (!phone) return false;
    try {
      await remoteApproveDevice(phone.id);
      showToast(`${phone.name || "Your phone"} is connected`);
      return true;
    } catch (error) {
      this.note = String(error);
      return false;
    }
  }

  private async approve(id: string, allow: boolean): Promise<void> {
    this.busy = true;
    this.note = null;
    try {
      if (allow) await remoteApproveDevice(id);
      else await remoteRevokeDevice(id);
    } catch (error) {
      this.note = String(error);
    } finally {
      this.busy = false;
      void this.render(true);
    }
  }

  private when(iso: string): string {
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return "just now";
    const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (seconds < 60) return "just now";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    return `${Math.round(hours / 24)} d ago`;
  }
}
