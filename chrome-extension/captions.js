// The corner caption's timing in a Chrome tab, the same as the app's takeover
// frame (src/overlay.ts): a line stays up long enough to be read before the
// next one replaces it, and the run's last line has its time before it fades.
// Kept out of background.js so it can be tested without Chrome.

export const CAPTION_MIN_MS = 2500;
export const CAPTION_MAX_MS = 9000;
export const CAPTION_MS_PER_WORD = 280;

/** How long a line stays up before the next one may replace it. */
export function holdFor(text) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.min(CAPTION_MAX_MS, Math.max(CAPTION_MIN_MS, 600 + words * CAPTION_MS_PER_WORD));
}

/**
 * One tab's captions. `push(text)` brings a new line, which waits while the one
 * on screen is still being read; `push("")` ends the run's captions, dropping a
 * line still waiting. `show(text)` puts a line up ("" takes it down), and
 * `ended()` runs once the run's last line is down.
 */
export function captionQueue(show, ended, now = Date.now, later = setTimeout, cancel = clearTimeout) {
  let shown = "";
  let since = 0;
  let waiting = "";
  let ending = false;
  let timer;

  function pump() {
    cancel(timer);
    if (!waiting && !ending) return;
    const left = shown ? since + holdFor(shown) - now() : 0;
    if (left > 0) {
      timer = later(pump, left);
      return;
    }
    if (waiting) {
      shown = waiting;
      since = now();
      waiting = "";
      show(shown);
      return;
    }
    if (shown) show("");
    shown = "";
    ending = false;
    ended();
  }

  return {
    push(text) {
      if (text) {
        ending = false;
        if (text !== shown) waiting = text;
      } else {
        ending = true;
        waiting = "";
      }
      pump();
    },
    /** The line on screen now, "" for none. */
    current: () => shown,
    stop: () => cancel(timer),
  };
}
