let toastEl: HTMLElement | null = null;
let toastTimer: number | undefined;

/** How long a toast stays, in milliseconds, unless it asks for longer. */
const TOAST_MS = 2600;

/** Transient bottom-centre message shared by the image actions and the picker. */
export function showToast(message: string, isError = false, ms = TOAST_MS) {
  if (toastEl) toastEl.remove();
  const toast = document.createElement("div");
  toast.className = `app-toast${isError ? " error" : ""}`;
  toast.textContent = message;
  document.body.appendChild(toast);
  toastEl = toast;
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.remove();
    if (toastEl === toast) toastEl = null;
  }, ms);
}
