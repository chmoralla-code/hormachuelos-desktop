/**
 * Which model's colours computer use wears while it drives.
 *
 * FABLE 5 drives in a warm orange, GPT-6 Astra in green; every other model
 * keeps the plain dark edge. The chat sets the look when a run starts, and two
 * places read it: the preview window's edge in the main window, and the
 * takeover frame drawn over the desktop, which is a window of its own. Both
 * windows share the app's storage, so the frame learns the look from there -
 * at start-up, on every takeover, and the moment it changes.
 */

export type CuLook = "fable" | "astra" | "";

const KEY = "hormachuelos.cu-look";

/** The look stored for the current run. */
export function readCuLook(): CuLook {
  try {
    const value = localStorage.getItem(KEY);
    return value === "fable" || value === "astra" ? value : "";
  } catch {
    return "";
  }
}

/** Put a look on this window's page (`data-cu-look` on the root). */
export function applyCuLook(look: CuLook = readCuLook()): void {
  const root = document.documentElement;
  if (look) root.dataset["cuLook"] = look;
  else delete root.dataset["cuLook"];
}

/** A run starts: remember its look for every window, and wear it here. */
export function setCuLook(look: CuLook): void {
  try {
    if (look) localStorage.setItem(KEY, look);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage can be unavailable; this window still wears the look.
  }
  applyCuLook(look);
  // The preview's own browser page draws its edge on the Rust side; tell it
  // too. Outside the desktop app (the phone) there is nothing to tell.
  void import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("set_cu_look", { look }))
    .catch(() => {});
}
