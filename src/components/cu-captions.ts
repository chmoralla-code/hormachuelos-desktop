/**
 * Live captions for full-power computer use.
 *
 * While the agent drives the PC, the software's own window steps aside, so
 * the user cannot read the chat. The takeover frame (overlay.ts) shows the
 * agent's own step narration in the screen's top-right corner instead - the
 * line it writes before a step ("Opening GitHub's token page to make the key
 * now."). Some models (FABLE 5, GPT-6 Astra) take steps without a word
 * between them; their steps get a plain line of their own ("Clicking
 * "Generate new token""). The thought is never quoted: thinking is locked for
 * every model, on screen as in the chat.
 * Every line is shown whole, the moment its step starts, never half written.
 * The main window writes the line to the storage both windows share - the
 * same road the frame's colours take (cu-look.ts) - and the frame shows
 * whatever is there.
 */

import { api, type AgentEvent } from "../ipc";
import { speakPreviewLine, stopPreviewVoice } from "./cu-voice";

export interface Caption {
  text: string;
  /** When it was written, so the frame can tell a fresh line from an old one. */
  at: number;
}

const KEY = "hormachuelos.cu-caption";

/** The caption stored for the frame, if any. */
export function readCaption(): Caption | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Caption;
    return value && typeof value.text === "string" && value.text ? value : null;
  } catch {
    return null;
  }
}

/** Whether captions are read aloud. On unless the user turned it off in Settings. */
const VOICE_KEY = "hormachuelos.cu-voice";

export function voiceOverOn(): boolean {
  try {
    return localStorage.getItem(VOICE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setVoiceOver(on: boolean): void {
  try {
    localStorage.setItem(VOICE_KEY, on ? "on" : "off");
  } catch {
    /* the choice lasts for this session only */
  }
  // Muting cuts the line being read, not just the next one. The takeover
  // frame hears the change through the storage event (isVoiceKey).
  if (!on) stopPreviewVoice();
  window.dispatchEvent(new Event(VOICE_CHANGE));
}

/** Fired in this window when the voice is muted or unmuted, so every switch shows it. */
export const VOICE_CHANGE = "cu-voice-change";

/** Whether a storage change is the voice switch, seen from another window. */
export function isVoiceKey(key: string | null): boolean {
  return key === VOICE_KEY || key === null;
}

/** A caption as it should be spoken: masked text and quote marks read cleanly. */
export function spokenText(text: string): string {
  return text
    .replace(/•+/g, "hidden")
    .replace(/["“”]/g, "")
    .replace(/\.{3}/g, ", ")
    .trim();
}

export function isCaptionKey(key: string | null): boolean {
  return key === KEY || key === null;
}

/** Anything shaped like a key or token: a long unbroken run of letters and digits. */
const TOKEN_LIKE = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{20,}\b/g;

/** A narration's length on screen: about three lines in the corner. */
const MAX_NARRATION = 220;

/** Markdown and code marks out, whitespace folded, token-shaped text masked. */
function clean(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|[*#>]/g, "")
    .replace(TOKEN_LIKE, "••••••")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split folded text after each . ! or ?. No lookbehind: macOS before 13.3
 * cannot parse one, and a parse error in this startup chunk left the whole
 * window blank.
 */
function splitSentences(flat: string): string[] {
  return flat.replace(/([.!?])\s+/g, "$1\n").split("\n");
}

/**
 * Narration as a subtitle: markdown and code marks out, whitespace folded,
 * token-shaped text masked, and cut at a sentence when it runs long.
 */
export function narrationLine(text: string): string {
  const flat = clean(text);
  if (flat.length <= MAX_NARRATION) return flat;
  const sentences = splitSentences(flat);
  let line = "";
  for (const sentence of sentences) {
    if ((line ? `${line} ${sentence}` : sentence).length > MAX_NARRATION) break;
    line = line ? `${line} ${sentence}` : sentence;
  }
  return line || `${flat.slice(0, MAX_NARRATION - 3).trimEnd()}...`;
}

/** A short quoted name, masked if it looks like a secret. */
function quoted(value: unknown, max = 40): string {
  if (typeof value !== "string") return "";
  const flat = value.replace(/\s+/g, " ").trim().replace(TOKEN_LIKE, "••••••");
  if (!flat) return "";
  return `"${flat.length > max ? `${flat.slice(0, max - 3)}...` : flat}"`;
}

/** A web address as people say it: the site's name, "github.com". */
function siteOf(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!/^(https?:\/\/|www\.)\S+$/i.test(text) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(text)) {
    return "";
  }
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** An app or file by its plain name: "Chrome", "Notes.txt". */
function appOf(value: unknown): string {
  if (typeof value !== "string") return "";
  const name = value.trim().split(/[\\/]/).pop() ?? "";
  const plain = name.replace(/\.exe$/i, "");
  if (!plain) return "";
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

function argsOf(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** The step being taken, in plain words. */
export function describeStep(name: string, raw: unknown): string {
  const args = argsOf(raw);
  const element = quoted(args["element"]);
  const windowName = appOf(args["window"]);
  switch (name) {
    case "take_screenshot":
    case "browser_screenshot":
      return windowName ? `Looking at ${windowName}` : "Looking at the screen";
    case "desktop_windows":
      return "Checking which windows are open";
    case "desktop_screens":
      return "Checking the screens";
    case "desktop_find":
      return windowName ? `Reading the buttons in ${windowName}` : "Reading the buttons on screen";
    case "desktop_sequence":
      return "Running desktop steps";
    case "desktop_click":
    case "browser_click": {
      const clicks = Number(args["clicks"]);
      const how =
        clicks >= 3
          ? "Triple-clicking"
          : clicks === 2
            ? "Double-clicking"
            : String(args["button"] ?? "").toLowerCase() === "right"
              ? "Right-clicking"
              : "Clicking";
      return element ? `${how} ${element}` : how;
    }
    case "desktop_move":
    case "browser_hover":
      return "Moving the pointer";
    case "desktop_drag":
    case "browser_drag":
      return "Dragging";
    case "desktop_draw":
      return "Drawing";
    case "desktop_scroll":
      return "Scrolling";
    case "browser_scroll": {
      const text = quoted(args["text"]);
      return text ? `Scrolling to ${text}` : "Scrolling";
    }
    case "desktop_type":
    case "browser_type": {
      // In the user's own Chrome the field is not known here, so what is typed stays off the
      // on-page caption and the voice (it may be a code or a card number): the page shows it anyway.
      if (String(args["target"] ?? "").trim().toLowerCase() === "chrome") return "Typing";
      // What goes into a password, key or code field never reaches the screen.
      const field = String(args["element"] ?? "");
      if (/pass|secret|token|key|pin|code|otp|credential/i.test(field)) {
        return element ? `Filling in ${element}` : "Typing";
      }
      const site = siteOf(args["text"]);
      if (site) return `Going to ${site}`;
      const text = quoted(args["text"]);
      return text ? `Typing ${text}` : "Typing";
    }
    case "desktop_keys":
    case "browser_press": {
      const keys = Array.isArray(args["keys"]) ? (args["keys"] as unknown[]).join("+") : args["keys"] ?? args["key"];
      return typeof keys === "string" && keys ? `Pressing ${keys}` : "Pressing a key";
    }
    case "desktop_focus":
      return windowName ? `Switching to ${windowName}` : "Switching windows";
    case "desktop_launch": {
      const site = siteOf(args["target"]);
      if (site) return `Going to ${site}`;
      const app = appOf(args["target"]);
      return app ? `Opening ${app}` : "Opening an app";
    }
    case "browser_open": {
      const site = siteOf(args["url"]);
      return site ? `Going to ${site}` : "Opening a page";
    }
    case "browser_read":
      return "Reading the page";
    case "browser_upload":
      return "Uploading a file";
    case "browser_sequence":
      return "Running browser steps";
    case "desktop_wait":
      return "Waiting for the screen";
    case "web_search":
      return "Searching the web";
    case "read_file":
      return "Reading a file";
    case "write_file":
    case "edit_file":
      return "Editing a file";
    case "run_command":
      return "Running a command";
    case "generate_image":
      return "Creating an image";
    case "generate_video":
      return "Creating a video";
    case "done":
      return "Done";
    default:
      return "Working on it";
  }
}

function write(caption: Caption | null) {
  try {
    if (caption) localStorage.setItem(KEY, JSON.stringify(caption));
    else localStorage.removeItem(KEY);
  } catch {
    /* no storage: the frame simply shows no caption */
  }
}

/** A fresh start: no caption left over from a run that ended with the app. */
export function clearCaption(): void {
  write(null);
}

/** What the agent has written since its last step, per chat. */
const narration = new Map<string, string>();

/** When each chat last showed a line in the agent's own words. */
const narratedAt = new Map<string, number>();

/** Its own words stay up through the quiet steps that follow for this long. */
const NARRATION_COVERS_MS = 6_000;

/**
 * Chats that took a step in the user's Chrome. That tab shows the same line in
 * its own corner (the extension draws it), and hears when the run ends.
 */
const inChrome = new Set<string>();

function toChrome(session: string, text: string): void {
  api.chromeCaption(session, text).catch(() => {
    /* no Chrome connected: the line shows here alone */
  });
}

/** Whether a step runs in the user's Chrome (`target: "chrome"`) rather than the pane. */
function chromeStep(name: string, raw: unknown): boolean {
  return name.startsWith("browser_") && String(argsOf(raw)["target"] ?? "").trim().toLowerCase() === "chrome";
}

/**
 * Feed one run event. Only the main agent's own words count: a helper's work
 * is not what the user is watching on screen. Narration streams in while the
 * agent writes it, and goes on screen whole when its step starts. A step with
 * none leaves a fresh line up, or is captioned in plain words.
 */
export function feedCaption(event: AgentEvent): void {
  switch (event.kind) {
    case "assistant_chunk":
      if (event.parent_id) return;
      narration.set(event.session_id, (narration.get(event.session_id) ?? "") + event.text);
      return;
    case "tool_call": {
      if (event.parent_id) return;
      const line = narrationLine(narration.get(event.session_id) ?? "");
      narration.delete(event.session_id);
      const now = Date.now();
      // A step in the preview window (the browser_* tools) has no takeover
      // frame to read it, so the main window speaks it (cu-voice.ts). Every
      // other step is the frame's to read, and only while it is driving.
      const inPreview = event.name.startsWith("browser_");
      const chrome = chromeStep(event.name, event.arguments);
      if (chrome) inChrome.add(event.session_id);
      if (line) {
        narratedAt.set(event.session_id, now);
        write({ text: line, at: now });
        if (inPreview) speakPreviewLine(line);
        if (chrome) toChrome(event.session_id, line);
        return;
      }
      if (now - (narratedAt.get(event.session_id) ?? 0) < NARRATION_COVERS_MS) return;
      const plain = describeStep(event.name, event.arguments);
      write({ text: plain, at: now });
      if (inPreview) speakPreviewLine(plain);
      if (chrome) toChrome(event.session_id, plain);
      return;
    }
    case "completed":
    case "cancelled":
    case "error":
      if (inChrome.delete(event.session_id)) toChrome(event.session_id, "");
      narration.delete(event.session_id);
      narratedAt.delete(event.session_id);
      write(null);
      stopPreviewVoice();
      return;
    default:
      return;
  }
}
