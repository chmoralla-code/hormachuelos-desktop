/**
 * The client's own switches for the chat's motion and pictures (Settings →
 * General → Animations & effects). Both are on by default (motion starts off
 * on a low-spec PC, see `lowSpec`) and remembered per computer. They only set a mark on the page root; the stylesheet does the
 * rest (see the `[data-motion="off"]` and `[data-icons="off"]` rules at the end
 * of app.css), so every model's look - Max, Astra, Paper - is covered at once.
 */

const MOTION_KEY = "horma.effects.motion";
const ICONS_KEY = "horma.effects.icons";

/**
 * A low-spec computer: four cores or fewer. The freeze reports from such PCs
 * (old Intel graphics, 8 GB) show the window stalling for seconds even on a
 * small, idle chat with the animations on, so there the animations start off.
 * A choice the client made in Settings always wins over this default.
 */
function lowSpec(): boolean {
  const cores = navigator.hardwareConcurrency ?? 8;
  return cores > 0 && cores <= 4;
}

function read(key: string, fallback = true): boolean {
  try {
    const saved = localStorage.getItem(key);
    return saved === null ? fallback : saved !== "off";
  } catch {
    return fallback;
  }
}

function write(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "on" : "off");
  } catch {
    /* the choice lasts for this session only */
  }
}

/** Whether the chat animates: thinking shimmer, rows landing, words typing in. */
export function motionOn(): boolean {
  return read(MOTION_KEY, !lowSpec());
}

/** Whether tool steps and notes show their small pictures. */
export function toolIconsOn(): boolean {
  return read(ICONS_KEY);
}

export function setMotion(on: boolean) {
  write(MOTION_KEY, on);
  applyEffects();
}

export function setToolIcons(on: boolean) {
  write(ICONS_KEY, on);
  applyEffects();
}

/** Put the saved choices on the page. Called at startup and on every change. */
export function applyEffects() {
  const root = document.documentElement;
  if (motionOn()) delete root.dataset["motion"];
  else root.dataset["motion"] = "off";
  if (toolIconsOn()) delete root.dataset["icons"];
  else root.dataset["icons"] = "off";
}
