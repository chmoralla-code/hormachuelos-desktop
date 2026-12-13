/**
 * Which system the app runs on. Full-potential computer use (driving the real
 * pointer and other apps) is on Windows, on Linux X11 desktops, and on a Mac
 * once macOS grants Accessibility and Screen Recording. Gate it on
 * `HAS_DESKTOP_CONTROL`, not on the system's name, so a new system gets the
 * right answer without another edit.
 */
const PLATFORM = navigator.platform || navigator.userAgent || "";

export const IS_MAC = /mac/i.test(PLATFORM);

// "Win32" / "Win64" as the platform, or "Windows NT" in the user agent - never
// a bare "win" anywhere, which "Darwin" would also match.
export const IS_WINDOWS = /^win/i.test(navigator.platform || "") || /Windows NT/.test(navigator.userAgent || "");

export const IS_LINUX = !IS_MAC && !IS_WINDOWS && /linux/i.test(PLATFORM);

export const HAS_DESKTOP_CONTROL = IS_WINDOWS || IS_LINUX || IS_MAC;

/** How full potential is granted: Windows' consent, macOS's permissions, or the Linux desktop's. */
export const CONTROL_CONSENT = IS_WINDOWS
  ? "Windows asks for its usual consent each time the app starts."
  : IS_MAC
    ? "macOS asks once for Accessibility and Screen Recording."
    : "It works on X11 (Xorg) desktops, and on GNOME 48+ or KDE Plasma 6, which ask you once.";

/** The key that stops a run. Plain Esc, except on a Linux Wayland desktop,
 *  where the desktop hands out a shortcut (`learnControl` sets it). */
export let STOP_KEY = "Esc";

export function learnControl(state: { stopKey?: string | null; sign?: string | null }): void {
  if (state.stopKey) STOP_KEY = state.stopKey;
  if (state.sign) CONTROL_SIGN = state.sign;
}

/** What shows while the AI drives: the frame, except on a Linux Wayland
 *  desktop, which shows its own remote-control sign (`learnControl` sets it). */
export let CONTROL_SIGN = "A gradient frame shows whenever the AI has control";

/** The line shown while full potential turns on. */
export const CONTROL_ASKING = IS_WINDOWS ? "Asking Windows..." : "Turning it on...";

/** Who could not finish turning it on, for the fallback error line. */
export const CONTROL_ASKER = IS_WINDOWS ? "Windows" : "The system";

/** What this computer is called in a sentence ("the whole Mac"). */
export const SYSTEM_NAME = IS_MAC ? "Mac" : IS_WINDOWS ? "PC" : "computer";
