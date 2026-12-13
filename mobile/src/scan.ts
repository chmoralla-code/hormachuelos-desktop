// Pairing by QR: the PC shows https://hormachuelos.com/app/#pair=CODE next to
// its pairing code. A phone gets the code either by opening that link (any
// camera app) or by scanning it here with the camera.

/** Where a pairing link may point: the site, or the page this phone app runs on. */
const PAIR_HOSTS = new Set(["hormachuelos.com", "www.hormachuelos.com", location.hostname]);
/** Pairing codes: eight letters and digits, in two fours (remote.ts CODE_ALPHABET). */
const CODE_SHAPE = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/;

/** The code in a pairing link, or a bare code; null for anything else. */
export function pairCodeFrom(text: string): string | null {
  let code = text.trim();
  if (/^https?:\/\//i.test(code)) {
    let url: URL;
    try {
      url = new URL(code);
    } catch {
      return null;
    }
    if (!PAIR_HOSTS.has(url.hostname)) return null;
    const match = /(?:^#|&)pair=([^&]+)/.exec(url.hash);
    if (!match) return null;
    try {
      code = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }
  code = code.trim().toUpperCase();
  return CODE_SHAPE.test(code) ? code : null;
}

/** Whether this browser can show the camera at all (it needs https or localhost). */
export function canScan(): boolean {
  return window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function";
}

function cameraProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera access is off. Allow the camera for HORMACHUELOS, or type the code instead.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found on this phone. Type the code instead.";
  if (name === "NotReadableError") return "Another app is using the camera. Close it, or type the code instead.";
  return "The camera could not start. Type the code instead.";
}

/**
 * A full-screen camera view that reads frames until it sees a pairing code,
 * then closes and hands the code over. Any other QR code is named and ignored.
 */
export function openScanner(onCode: (code: string) => void): void {
  const overlay = document.createElement("div");
  overlay.className = "scan";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "Scan the pairing QR code");
  const video = document.createElement("video");
  video.className = "scan-video";
  video.muted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  // Android's web view paints a grey "play" picture until frames come: show
  // nothing until the camera is actually live.
  video.poster = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  video.addEventListener("playing", () => video.classList.add("live"), { once: true });
  const frame = document.createElement("div");
  frame.className = "scan-frame";
  const hint = document.createElement("p");
  hint.className = "scan-hint";
  hint.textContent = "Starting the camera...";
  const cancel = document.createElement("button");
  cancel.className = "btn scan-cancel";
  cancel.textContent = "Cancel";
  overlay.append(video, frame, hint, cancel);
  document.body.appendChild(overlay);

  let stream: MediaStream | null = null;
  let closed = false;
  const close = () => {
    closed = true;
    stream?.getTracks().forEach((track) => track.stop());
    overlay.remove();
    window.removeEventListener("popstate", close);
  };
  cancel.addEventListener("click", close);
  // The phone's Back button closes the camera, not the page.
  history.pushState({ scan: true }, "");
  window.addEventListener("popstate", close);
  const finish = (code: string) => {
    close();
    if (history.state?.scan) history.back();
    onCode(code);
  };
  cancel.addEventListener("click", () => {
    if (history.state?.scan) history.back();
  });

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    } catch (error) {
      hint.textContent = cameraProblem(error);
      overlay.classList.add("failed");
      return;
    }
    if (closed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    hint.textContent = "Point the camera at the QR code on your computer.";
    const { default: jsQR } = await import("jsqr");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      hint.textContent = "This phone cannot read the camera here. Type the code instead.";
      return;
    }
    let warnedAt = 0;
    const look = () => {
      if (closed) return;
      if (video.readyState >= 2 && video.videoWidth) {
        // About 640 pixels across is plenty for a QR filling part of the view.
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const hit = jsQR(pixels.data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
        if (hit?.data) {
          const code = pairCodeFrom(hit.data);
          if (code) {
            finish(code);
            return;
          }
          if (Date.now() - warnedAt > 2500) {
            warnedAt = Date.now();
            hint.textContent = "That QR code is not a HORMACHUELOS pairing code.";
          }
        }
      }
      window.setTimeout(look, 150);
    };
    look();
  })();
}
