/**
 * The live screen of an Android device, from the device hub (src-tauri/src/device):
 * H.264 frames arrive on a WebSocket, WebCodecs decodes them onto a canvas,
 * and taps, swipes, keys and text go back on the same socket.
 *
 * Wire format (serve-emu, Apache-2.0): each binary message is a "SEMU" header
 * (16 bytes v1, 24 bytes v2: version, keyframe flag, timestamp) and one
 * Annex-B H.264 access unit; a keyframe carries its SPS/PPS in front. Text
 * messages are `{type:"video-session", size}` and `{ok}` acks. Coordinates
 * sent back are fractions 0..1 of the picture; the hub maps them to pixels.
 */

export type DeviceInput =
  | { type: "touch"; action: "down" | "move" | "up"; x: number; y: number; pointerId: number }
  | { type: "tap"; x: number; y: number }
  | { type: "swipe"; x1: number; y1: number; x2: number; y2: number; durationMs?: number }
  | { type: "key"; keycode: number; action?: "down" | "up"; metaState?: number }
  | { type: "text"; text: string }
  | { type: "home" | "back" | "recents" | "power" }
  | { type: "reset-video" };

export type StreamState = "connecting" | "live" | "stopped" | "error";

export interface FramePacket {
  data: Uint8Array;
  /** null when the message had no header (then read the NAL types). */
  isKey: boolean | null;
}

const MAGIC = 0x53454d55;
/** Frames waiting in the decoder before it is reset and a keyframe asked for. */
const MAX_BACKLOG = 8;
const TEXT_PIECE = 300;
/**
 * Reconnect schedule after a drop (about 44 s in total): expo-device-hub holds
 * a 30 s cooldown if scrcpy fails once mid-boot or during a display reset, so
 * retries must outlast that window before giving up.
 */
const RETRY_DELAYS_MS = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 8000];

export function parseFrame(raw: ArrayBuffer | Uint8Array): FramePacket {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength > 16) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, false) === MAGIC) {
      const version = view.getUint8(4);
      const isKey = (view.getUint8(5) & 1) !== 0;
      if (version === 2 && bytes.byteLength > 24) return { data: bytes.subarray(24), isKey };
      if (version === 1) return { data: bytes.subarray(16), isKey };
    }
  }
  return { data: bytes, isKey: null };
}

/** The NAL unit types in an Annex-B buffer, in order. */
export function nalTypes(data: Uint8Array): number[] {
  const types: number[] = [];
  for (let i = 0; i + 3 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && (data[i + 2] === 1 || (data[i + 2] === 0 && data[i + 3] === 1))) {
      const at = data[i + 2] === 1 ? i + 3 : i + 4;
      if (at < data.length) types.push(data[at] & 0x1f);
      i = at;
    }
  }
  return types;
}

/** The WebCodecs codec string from the SPS in a keyframe ("avc1.42C020"), or null. */
export function codecFromSps(data: Uint8Array): string | null {
  for (let i = 0; i + 7 < data.length; i++) {
    const three = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1;
    if (three && (data[i + 3] & 0x1f) === 7) {
      const hex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
      return `avc1.${hex(data[i + 4])}${hex(data[i + 5])}${hex(data[i + 6])}`;
    }
  }
  return null;
}

/** A point on screen as fractions of the picture, or null outside it. */
export function toFraction(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number }
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

/** Text in pieces of at most `max` UTF-16 units, never splitting a surrogate pair. */
export function splitText(text: string, max = TEXT_PIECE): string[] {
  const pieces: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(at + max, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    pieces.push(text.slice(at, end));
    at = end;
  }
  return pieces;
}

/** Android keycodes for the keys that are not plain text. */
export const KEYCODES: Record<string, number> = {
  Enter: 66,
  Backspace: 67,
  Tab: 61,
  Delete: 112,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93
};

const META_SHIFT = 0x1;
const META_CTRL = 0x1000;
const LETTER_A = 29;

/** What one key press becomes on the device: back, a keycode, text, or nothing. */
export function keyInput(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): DeviceInput | null {
  if (event.key === "Escape") return { type: "back" };
  const meta = (event.shiftKey ? META_SHIFT : 0) | (event.ctrlKey ? META_CTRL : 0);
  if (KEYCODES[event.key] !== undefined) return { type: "key", keycode: KEYCODES[event.key], metaState: meta };
  if ((event.ctrlKey || event.metaKey) && /^[a-z]$/i.test(event.key)) {
    // Ctrl+A/C/X/Z: the letter's keycode with Ctrl held.
    return { type: "key", keycode: LETTER_A + event.key.toLowerCase().charCodeAt(0) - 97, metaState: META_CTRL };
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if ([...event.key].length === 1) return { type: "text", text: event.key };
  return null;
}

/** A swipe that scrolls the way a mouse wheel turn means: wheel down shows what is below. */
export function wheelSwipe(deltaY: number, at: { x: number; y: number }): DeviceInput {
  const reach = Math.max(-0.35, Math.min(0.35, -deltaY / 600));
  const from = Math.max(0.05, Math.min(0.95, at.y));
  const to = Math.max(0.02, Math.min(0.98, from + reach));
  return { type: "swipe", x1: at.x, y1: from, x2: at.x, y2: to, durationMs: 180 };
}

export class DeviceStream {
  onState?: (state: StreamState, detail?: string) => void;
  /** The picture's size in device pixels, once known. */
  videoSize: { width: number; height: number } | null = null;
  /** Called after each drawn frame (the 3D view copies the canvas then). */
  onFrame?: () => void;
  private ws: WebSocket | null = null;
  private decoder: VideoDecoder | null = null;
  private configured = false;
  private awaitingKey = true;
  private timestamp = 0;
  private closed = true;
  private retries = 0;
  private retryTimer = 0;
  private target: { url: string; token: string } | null = null;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly detach: Array<() => void> = [];
  readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    canvas.tabIndex = 0;
    this.wireInput();
  }

  /** Open the stream for one device of one hub. */
  connect(hubUrl: string, token: string, deviceId: string) {
    this.close();
    const ws = hubUrl.replace(/^http/, "ws");
    this.target = { url: `${ws}/vendor/serve-emu/ws?device=${encodeURIComponent(deviceId)}&frame-meta=1`, token };
    this.closed = false;
    this.retries = 0;
    this.open();
  }

  close() {
    this.closed = true;
    window.clearTimeout(this.retryTimer);
    this.ws?.close(1000);
    this.ws = null;
    this.resetDecoder();
  }

  dispose() {
    this.close();
    for (const off of this.detach.splice(0)) off();
  }

  send(message: DeviceInput) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ ...message, ack: false }));
  }

  typeText(text: string) {
    for (const piece of splitText(text)) this.send({ type: "text", text: piece });
  }

  private open() {
    if (!this.target) return;
    if (typeof VideoDecoder === "undefined") {
      this.onState?.("stopped", "This system's web view cannot decode video, so the screen cannot be shown here.");
      return;
    }
    this.onState?.("connecting", this.retries >= 2 ? "Waiting for device screen..." : "Connecting...");
    // A browser cannot set headers on a WebSocket; the hub reads the token from the subprotocol.
    const ws = new WebSocket(this.target.url, [`serve-emu.token.${this.target.token}`]);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onmessage = (event) => {
      // A socket that was replaced (reconnect, another device) is ignored.
      if (this.ws !== ws) return;
      if (typeof event.data === "string") return this.onText(event.data);
      this.onBinary(event.data as ArrayBuffer);
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.resetDecoder();
      if (this.closed) return;
      if (this.retries < RETRY_DELAYS_MS.length) {
        const delay = RETRY_DELAYS_MS[this.retries]!;
        this.retries += 1;
        this.retryTimer = window.setTimeout(() => !this.closed && this.open(), delay);
        return;
      }
      this.onState?.("stopped", event.reason || "The device stopped sending its screen.");
    };
  }

  private onText(raw: string) {
    try {
      const message = JSON.parse(raw);
      if (message?.type === "video-session" && message.size) {
        this.videoSize = { width: message.size.width, height: message.size.height };
        this.awaitingKey = true;
      } else if (message?.ok === false && typeof message.error === "string") {
        this.onState?.("error", message.error);
      }
    } catch {
      /* not ours */
    }
  }

  private onBinary(buffer: ArrayBuffer) {
    const frame = parseFrame(buffer);
    const types = frame.isKey === null || !this.configured ? nalTypes(frame.data) : [];
    const isKey = frame.isKey ?? types.includes(5);
    if (this.awaitingKey && !isKey) return;
    if (!this.configured) {
      const codec = codecFromSps(frame.data);
      if (!codec) return;
      this.makeDecoder(codec);
    }
    const decoder = this.decoder;
    if (!decoder || decoder.state !== "configured") return;
    if (decoder.decodeQueueSize > MAX_BACKLOG) {
      this.resetDecoder();
      this.send({ type: "reset-video" });
      return;
    }
    this.awaitingKey = false;
    this.timestamp += 16_667;
    decoder.decode(new EncodedVideoChunk({ type: isKey ? "key" : "delta", timestamp: this.timestamp, data: frame.data }));
  }

  private makeDecoder(codec: string) {
    this.decoder = new VideoDecoder({
      output: (picture) => {
        const width = picture.displayWidth;
        const height = picture.displayHeight;
        if (this.canvas.width !== width || this.canvas.height !== height) {
          this.canvas.width = width;
          this.canvas.height = height;
          this.canvas.style.aspectRatio = `${width} / ${height}`;
        }
        this.videoSize = { width, height };
        this.ctx.drawImage(picture, 0, 0);
        picture.close();
        if (this.retries) this.retries = 0;
        this.onState?.("live");
        this.onFrame?.();
      },
      error: (err) => {
        this.resetDecoder();
        this.onState?.("error", err.message);
        this.send({ type: "reset-video" });
      }
    });
    // No `description`: the frames are Annex-B, which WebCodecs reads as is.
    this.decoder.configure({ codec, optimizeForLatency: true });
    this.configured = true;
  }

  private resetDecoder() {
    try {
      if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    } catch {
      /* already gone */
    }
    this.decoder = null;
    this.configured = false;
    this.awaitingKey = true;
  }

  /** Where a point lands on the picture; the 3D view replaces this with its own aim. */
  pointAt: (clientX: number, clientY: number) => { x: number; y: number } | null = (x, y) =>
    toFraction(x, y, this.canvas.getBoundingClientRect());

  /** The element the pointer and keys are read from (the 3D view swaps in its own). */
  private inputTarget(): HTMLElement {
    return this.canvas;
  }

  /** Listen for the person's pointer, wheel, keys and paste on `target`. */
  wireInputOn(target: HTMLElement): () => void {
    const offs: Array<() => void> = [];
    const off = () => {
      for (const remove of offs.splice(0)) remove();
    };
    this.detach.push(off);
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      offs.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    const down = new Set<number>();
    const last = new Map<number, { x: number; y: number }>();
    on("pointerdown", (e) => {
      const at = this.pointAt(e.clientX, e.clientY);
      if (!at || e.button !== 0) return;
      e.preventDefault();
      target.focus();
      target.setPointerCapture(e.pointerId);
      down.add(e.pointerId);
      last.set(e.pointerId, at);
      this.send({ type: "touch", action: "down", ...at, pointerId: e.pointerId });
    });
    on("pointermove", (e) => {
      if (!down.has(e.pointerId)) return;
      const at = this.pointAt(e.clientX, e.clientY) ?? last.get(e.pointerId)!;
      last.set(e.pointerId, at);
      this.send({ type: "touch", action: "move", ...at, pointerId: e.pointerId });
    });
    const up = (e: PointerEvent) => {
      if (!down.delete(e.pointerId)) return;
      const at = this.pointAt(e.clientX, e.clientY) ?? last.get(e.pointerId)!;
      last.delete(e.pointerId);
      this.send({ type: "touch", action: "up", ...at, pointerId: e.pointerId });
    };
    on("pointerup", up);
    on("pointercancel", up);
    let wheelAt = 0;
    on(
      "wheel",
      (e) => {
        const at = this.pointAt(e.clientX, e.clientY);
        if (!at) return;
        e.preventDefault();
        const now = performance.now();
        if (now - wheelAt < 220) return;
        wheelAt = now;
        this.send(wheelSwipe(e.deltaY, at));
      },
      { passive: false }
    );
    on("keydown", (e) => {
      if (e.repeat && e.key.length === 1) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") return; // paste event carries the text
      const input = keyInput(e);
      if (!input) return;
      e.preventDefault();
      if (input.type === "key") {
        this.send({ ...input, action: "down" });
        this.send({ ...input, action: "up" });
      } else if (input.type === "text") {
        this.typeText(input.text);
      } else {
        this.send(input);
      }
    });
    on("paste", (e) => {
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!text) return;
      e.preventDefault();
      this.typeText(text);
    });
    return off;
  }

  private wireInput() {
    this.wireInputOn(this.inputTarget());
  }
}
