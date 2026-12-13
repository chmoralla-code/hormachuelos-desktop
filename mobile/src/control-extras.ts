// Phone control's extras sheet, opened from the in-control bar: paste the
// phone's copied text on the computer, copy the computer's clipboard to the
// phone, and send a file into the computer's Downloads folder.
//
// Requests ride the session's sealed line (control.ts); the computer answers
// with sealed "clip" and "file-saved" messages, routed here. The phone's
// clipboard is only read on a tap of "Paste on computer", never by itself.

import { uploadRemoteFile } from "./cloud";
import { shortcutChord } from "./control-core";
import { controlLive, controlOs, controlSend, type ControlHost } from "./control";

/** The most clipboard text that travels either way (the computer cuts there too). */
const CLIP_LIMIT = 20_000;
/** The same limit as a file attached in chat; the computer refuses bigger ones. */
const FILE_LIMIT = 20 * 1024 * 1024;
const CLIP_WAIT_MS = 15_000;
const FILE_WAIT_MS = 120_000;

interface Sheet {
  overlay: HTMLElement;
  pasteBox: HTMLTextAreaElement;
  pasteStatus: HTMLElement;
  copyBox: HTMLTextAreaElement;
  copyButton: HTMLButtonElement;
  copyStatus: HTMLElement;
  fileButton: HTMLButtonElement;
  fileStatus: HTMLElement;
  clipTimer?: number;
  fileTimer?: number;
}

let sheet: Sheet | null = null;

/** Opens the sheet over the eye view. */
export function openExtras(host: ControlHost): void {
  if (sheet || !controlLive()) return;
  const { el } = host;
  const overlay = el("div", "sheet-overlay control-extras");
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeExtras();
  });
  const panel = el("div", "sheet-panel");
  panel.appendChild(el("div", "sheet-handle"));
  const head = el("div", "sheet-head");
  head.appendChild(el("div", "sheet-title", "Clipboard and files"));
  const close = el("button", "icon-btn");
  close.appendChild(host.icon("x", 20));
  close.title = "Close";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", () => closeExtras());
  head.appendChild(close);
  const body = el("div", "sheet-body");

  // Paste on computer.
  const pasteButton = el("button", "btn primary", "Paste on computer") as HTMLButtonElement;
  const pasteBox = el("textarea", "control-extras-text hidden") as HTMLTextAreaElement;
  pasteBox.placeholder = "Paste here (press and hold, then Paste), then tap Paste on computer.";
  pasteBox.maxLength = CLIP_LIMIT;
  const pasteStatus = el("div", "control-extras-status");
  pasteButton.addEventListener("click", () => void pasteOnComputer());

  // Copy from computer.
  const getButton = el("button", "btn", "Copy from computer") as HTMLButtonElement;
  const copyBox = el("textarea", "control-extras-text hidden") as HTMLTextAreaElement;
  copyBox.readOnly = true;
  const copyButton = el("button", "btn small hidden", "Copy") as HTMLButtonElement;
  const copyStatus = el("div", "control-extras-status");
  getButton.addEventListener("click", () => askClipboard());
  copyButton.addEventListener("click", () => void copyToPhone());

  // Send a file.
  const picker = document.createElement("input");
  picker.type = "file";
  picker.hidden = true;
  const fileButton = el("button", "btn", "Send a file") as HTMLButtonElement;
  const fileStatus = el("div", "control-extras-status");
  fileButton.addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (file) void sendFile(host, file);
  });

  const section = (title: string, hint: string, ...nodes: HTMLElement[]) => {
    const label = el("div", "section-label");
    label.appendChild(el("span", "", title));
    body.append(label, el("div", "sheet-hint", hint), ...nodes);
  };
  section(
    "Paste on computer",
    "Puts the text you copied on this phone where the cursor is on your computer.",
    pasteBox,
    pasteButton,
    pasteStatus
  );
  section("Copy from computer", "Brings over the text copied on your computer.", getButton, copyBox, copyButton, copyStatus);
  section("Send a file", "Up to 20 MB. It is saved in your computer's Downloads folder.", fileButton, picker, fileStatus);

  panel.append(head, body);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  sheet = { overlay, pasteBox, pasteStatus, copyBox, copyButton, copyStatus, fileButton, fileStatus };
}

/** Closes the sheet (also when the session ends). */
export function closeExtras(): void {
  if (!sheet) return;
  window.clearTimeout(sheet.clipTimer);
  window.clearTimeout(sheet.fileTimer);
  sheet.overlay.remove();
  sheet = null;
}

/** A sealed message from the computer, already opened. */
export function extrasMessage(message: any): void {
  if (!sheet || !message || typeof message !== "object") return;
  if (message.kind === "clip" && sheet.clipTimer !== undefined) {
    window.clearTimeout(sheet.clipTimer);
    sheet.clipTimer = undefined;
    const text = typeof message.text === "string" ? message.text : "";
    sheet.copyBox.value = text;
    sheet.copyBox.classList.toggle("hidden", !text);
    sheet.copyButton.classList.toggle("hidden", !text);
    sheet.copyStatus.textContent = !text
      ? "Your computer's clipboard has no text."
      : message.cut
        ? "Only the first 20,000 characters came across."
        : "";
  } else if (message.kind === "file-saved" && sheet.fileTimer !== undefined) {
    window.clearTimeout(sheet.fileTimer);
    sheet.fileTimer = undefined;
    sheet.fileButton.disabled = false;
    const name = typeof message.name === "string" ? message.name : "the file";
    sheet.fileStatus.textContent = message.ok
      ? `Saved to Downloads as ${name}`
      : typeof message.error === "string" && message.error
        ? message.error
        : "Your computer could not save the file.";
  }
}

async function pasteOnComputer(): Promise<void> {
  const current = sheet;
  if (!current) return;
  let text = current.pasteBox.classList.contains("hidden") ? "" : current.pasteBox.value;
  if (!text) {
    try {
      text = (await navigator.clipboard?.readText()) ?? "";
    } catch {
      text = "";
    }
  }
  if (sheet !== current) return;
  if (!text) {
    // The browser said no (or the clipboard is empty): let the person paste it in by hand.
    current.pasteBox.classList.remove("hidden");
    current.pasteBox.focus();
    current.pasteStatus.textContent = "This phone did not share its clipboard. Paste the text in the box above.";
    return;
  }
  const chars = Array.from(text);
  if (!controlSend({ kind: "clip-set", text: chars.slice(0, CLIP_LIMIT).join("") }, true)) {
    current.pasteStatus.textContent = "Control has ended.";
    return;
  }
  const pasted = controlSend({ kind: "key", keys: shortcutChord("paste", controlOs()) });
  current.pasteBox.value = "";
  current.pasteBox.classList.add("hidden");
  current.pasteStatus.textContent = !pasted
    ? "Copied to your computer. Someone is using the mouse there, so it was not pasted."
    : chars.length > CLIP_LIMIT
      ? "Pasted the first 20,000 characters on your computer."
      : "Pasted on your computer.";
}

function askClipboard(): void {
  const current = sheet;
  if (!current) return;
  if (!controlSend({ kind: "clip-get" }, true)) {
    current.copyStatus.textContent = "Control has ended.";
    return;
  }
  window.clearTimeout(current.clipTimer);
  current.copyStatus.textContent = "Asking your computer...";
  current.clipTimer = window.setTimeout(() => {
    if (sheet !== current) return;
    current.clipTimer = undefined;
    current.copyStatus.textContent = "Your computer did not answer. Try again.";
  }, CLIP_WAIT_MS);
}

async function copyToPhone(): Promise<void> {
  const current = sheet;
  if (!current || !current.copyBox.value) return;
  try {
    await navigator.clipboard.writeText(current.copyBox.value);
    current.copyStatus.textContent = "Copied to this phone.";
    return;
  } catch {
    /* older browsers, or a page without clipboard access: select it instead */
  }
  current.copyBox.focus();
  current.copyBox.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {}
  current.copyStatus.textContent = copied ? "Copied to this phone." : "The text is selected: press and hold it, then Copy.";
}

async function sendFile(host: ControlHost, file: File): Promise<void> {
  const current = sheet;
  const pairing = host.pairing();
  if (!current || !pairing) return;
  if (file.size > FILE_LIMIT) {
    current.fileStatus.textContent = `${file.name} is bigger than 20 MB.`;
    return;
  }
  current.fileButton.disabled = true;
  current.fileStatus.textContent = `Sending ${file.name}...`;
  try {
    const uploaded = await uploadRemoteFile(pairing.desktopId, file);
    if (sheet !== current) return;
    if (!controlSend({ kind: "file", path: uploaded.path, name: uploaded.name, size: uploaded.size }, true)) {
      throw new Error("Control has ended.");
    }
    current.fileStatus.textContent = `Saving ${file.name} on your computer...`;
    current.fileTimer = window.setTimeout(() => {
      if (sheet !== current) return;
      current.fileTimer = undefined;
      current.fileButton.disabled = false;
      current.fileStatus.textContent = "Your computer did not say whether it saved the file. Check its Downloads folder.";
    }, FILE_WAIT_MS);
  } catch (error) {
    if (sheet !== current) return;
    current.fileButton.disabled = false;
    current.fileStatus.textContent = String(error instanceof Error ? error.message : error) || "The file could not be sent.";
  }
}

/** The in-control bar's button for this sheet. */
export function clipboardIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M9 4h6v3H9zM9 5H6v16h12V5h-3M9 12h6M9 16h4");
  svg.appendChild(path);
  return svg;
}
