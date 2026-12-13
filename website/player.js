// The three recordings in the computer-use section share one small player:
// click the picture (or the button) to play and pause, zoom with the buttons or
// by dragging a zoomed picture, and expand the reel into a full-screen stage.
//
// The reel in the middle of the screen starts on its own, with its music; the
// others hold their poster. Browsers only allow sound after a real gesture, so
// when the music is refused the picture keeps playing silently and a small
// pill offers the one tap that turns it on.

const STEPS = [1, 1.25, 1.5, 2, 2.5, 3];
const MAX_ZOOM = STEPS[STEPS.length - 1];
const SPEAKER =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 9h3l4-3.5v13l-4-3.5h-3z" /><path d="M15 9.5a3.6 3.6 0 0 1 0 5M17.7 7a7.2 7.2 0 0 1 0 10" /></svg>';
const UNLOCK_EVENTS = ["pointerdown", "keydown"];

const players = [];
let active = null; // the reel in the middle of the screen
let wantsSound = true; // the reader has not muted the recordings
let holdUntil = 0; // a tap keeps that reel in charge for a moment
let queued = false;

/* ── Which reel is in the middle of the screen? ─────────────────────────── */

function setActive(next, manual) {
  if (manual) holdUntil = performance.now() + 4000;
  if (next === active) {
    if (manual && active) active.start();
    return;
  }
  if (active) active.stop();
  active = next;
  if (active) active.start();
}

function pick() {
  // An expanded reel owns the stage until it is closed.
  if (document.querySelector(".reel.is-theater")) return;
  if (performance.now() < holdUntil) return;

  const viewport = window.innerHeight;
  let best = null;
  let bestDistance = Infinity;
  for (const player of players) {
    if (player.askedToPause()) continue;
    const box = player.reel.getBoundingClientRect();
    const ratio = (Math.min(box.bottom, viewport) - Math.max(box.top, 0)) / Math.min(box.height, viewport);
    if (ratio < 0.5) continue;
    const distance = Math.abs(box.top + box.height / 2 - viewport / 2);
    if (distance < bestDistance) {
      best = player;
      bestDistance = distance;
    }
  }
  setActive(best, false);
}

function queuePick() {
  if (queued) return;
  queued = true;
  window.requestAnimationFrame(() => {
    queued = false;
    pick();
  });
}

/* ── Sound ──────────────────────────────────────────────────────────────── */

// The first real tap (anywhere) is what browsers wait for before an
// already-playing picture is allowed to make noise.
function unlockSound(event) {
  for (const type of UNLOCK_EVENTS) document.removeEventListener(type, unlockSound);
  const target = event.target;
  const handled = target instanceof Element && target.closest(".reel-sound, .reel-hint");
  if (!handled) applySound();
}

function applySound() {
  for (const player of players) player.paintSound();
  if (!active) return;
  if (wantsSound) active.listen();
  else active.silence();
}

for (const type of UNLOCK_EVENTS) document.addEventListener(type, unlockSound);

window.addEventListener("scroll", queuePick, { passive: true });
window.addEventListener("resize", queuePick);
window.addEventListener("load", queuePick);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    for (const player of players) player.stop();
    active = null;
    return;
  }
  const expanded = players.find((player) => player.reel.classList.contains("is-theater"));
  if (expanded) setActive(expanded, true);
  else queuePick();
});

/* ── One player per reel ────────────────────────────────────────────────── */

for (const reel of document.querySelectorAll(".reel")) {
  const video = reel.querySelector("video");
  const stage = reel.querySelector(".reel-stage");
  const level = reel.querySelector(".reel-level");
  const playBtn = reel.querySelector(".reel-play");
  const outBtn = reel.querySelector(".reel-out");
  const inBtn = reel.querySelector(".reel-in");
  const soundBtn = reel.querySelector(".reel-sound");
  const expandBtn = reel.querySelector(".reel-expand");
  if (!video || !stage || !level || !playBtn || !outBtn || !inBtn || !soundBtn || !expandBtn) {
    continue;
  }

  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let pausedByReader = false; // the middle-of-screen rule must not fight a pause
  let fade = 0; // the volume ramp, so the music eases in instead of landing
  let watchdog = 0; // catches a browser sitting on an audible play() request

  /* The pill that offers the tap browsers want before they allow sound. */
  const hint = document.createElement("button");
  hint.type = "button";
  hint.className = "reel-hint";
  hint.hidden = true;
  hint.innerHTML = SPEAKER + "<span>Tap for sound</span>";
  hint.addEventListener("click", (event) => {
    event.stopPropagation();
    wantsSound = true;
    applySound();
  });
  stage.appendChild(hint);

  /* ── Play and pause ───────────────────────────────────────────────────── */

  const paintSound = () => {
    // "Sound on" is about the reader's choice, not the ramp: the icon lights
    // the moment the reel is unmuted, even while the volume eases in.
    const audible = !video.muted;
    reel.classList.toggle("is-sound", audible);
    soundBtn.setAttribute("aria-label", audible ? "Turn sound off" : "Turn sound on");
    hint.hidden = !(wantsSound && video.muted && !video.paused);
  };

  const paintPlay = () => {
    const playing = !video.paused && !video.ended;
    reel.classList.toggle("is-playing", playing);
    playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
    paintSound();
  };

  const fadeIn = () => {
    if (fade) window.cancelAnimationFrame(fade);
    const started = performance.now();
    const from = video.volume;
    const step = (now) => {
      // The first frame's timestamp can predate `started`; a negative volume throws.
      const t = Math.min(1, Math.max(0, (now - started) / 320));
      video.volume = from + (1 - from) * t;
      fade = t < 1 ? window.requestAnimationFrame(step) : 0;
    };
    fade = window.requestAnimationFrame(step);
  };

  const stopFade = () => {
    if (fade) {
      window.cancelAnimationFrame(fade);
      fade = 0;
    }
    if (watchdog) {
      window.clearTimeout(watchdog);
      watchdog = 0;
    }
  };

  // The picture keeps moving even when the music is refused.
  const playSilent = () => {
    stopFade();
    video.muted = true;
    video.volume = 1;
    if (video.paused) video.play().catch(() => {});
    paintSound();
  };

  // Play, and try to bring the music with it. If the browser refuses (no real
  // gesture on the page yet), the picture keeps playing silently and the pill
  // offers the tap that turns the sound on.
  const playWithSound = () => {
    stopFade();
    video.muted = false;
    video.volume = 0;
    const attempt = video.play();
    paintSound();
    if (attempt && attempt.catch) {
      attempt.then(fadeIn).catch(playSilent);
    } else {
      fadeIn();
    }
    // Chrome can hold an audible request without rejecting it while there has
    // been no gesture at all: if the picture still has not started a moment
    // later, play it silently and let the pill offer the tap.
    watchdog = window.setTimeout(() => {
      watchdog = 0;
      if (active === controller && video.paused && wantsSound) playSilent();
    }, 500);
  };

  const start = () => {
    if (wantsSound) playWithSound();
    else playSilent();
  };

  const stop = () => {
    stopFade();
    if (!video.paused) video.pause();
    video.volume = 1;
    paintSound();
  };

  const togglePlay = () => {
    if (video.paused) {
      pausedByReader = false;
      setActive(controller, true);
    } else {
      pausedByReader = true;
      video.pause();
    }
  };

  playBtn.addEventListener("click", togglePlay);
  video.addEventListener("play", paintPlay);
  video.addEventListener("pause", paintPlay);
  paintPlay();

  /* ── Zoom and pan ─────────────────────────────────────────────────────── */

  const paintZoom = () => {
    video.style.transform = "translate(" + panX + "px, " + panY + "px) scale(" + zoom + ")";
    level.textContent = Math.round(zoom * 100) + "%";
    reel.classList.toggle("is-zoomed", zoom > 1);
  };

  // Keep the picture inside its own frame: at zoom z the video may slide half
  // of the extra size in each direction, and no further.
  const clampPan = () => {
    const limitX = (video.offsetWidth * (zoom - 1)) / 2;
    const limitY = (video.offsetHeight * (zoom - 1)) / 2;
    panX = Math.max(-limitX, Math.min(limitX, panX));
    panY = Math.max(-limitY, Math.min(limitY, panY));
  };

  const setZoom = (next) => {
    zoom = Math.max(1, Math.min(MAX_ZOOM, next));
    if (zoom === 1) {
      panX = 0;
      panY = 0;
    }
    clampPan();
    paintZoom();
  };

  // Each press lands on the next stop in the direction of travel, so a reader
  // can always come back to exactly 100%.
  const stepZoom = (direction) => {
    const stops = direction > 0 ? STEPS : STEPS.slice().reverse();
    const next = stops.find((value) => (direction > 0 ? value > zoom + 0.001 : value < zoom - 0.001));
    setZoom(next || (direction > 0 ? MAX_ZOOM : 1));
  };

  outBtn.addEventListener("click", () => stepZoom(-1));
  inBtn.addEventListener("click", () => stepZoom(1));

  // Dragging is only for a zoomed picture; at 100% the page scrolls as usual.
  let panning = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;

  stage.addEventListener("pointerdown", (event) => {
    if (zoom === 1 || event.button !== 0) return;
    panning = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    originX = panX;
    originY = panY;
    stage.setPointerCapture(event.pointerId);
    reel.classList.add("is-panning");
  });

  stage.addEventListener("pointermove", (event) => {
    if (!panning) return;
    panX = originX + (event.clientX - startX);
    panY = originY + (event.clientY - startY);
    if (Math.abs(event.clientX - startX) + Math.abs(event.clientY - startY) > 3) moved = true;
    clampPan();
    paintZoom();
  });

  const endPan = (event) => {
    if (!panning) return;
    panning = false;
    reel.classList.remove("is-panning");
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
  };

  stage.addEventListener("pointerup", endPan);
  stage.addEventListener("pointercancel", endPan);

  // A click on the picture plays or pauses it - unless the pointer was a drag.
  stage.addEventListener("click", () => {
    if (moved) {
      moved = false;
      return;
    }
    togglePlay();
  });

  // Double click: straight to 200%, and straight back.
  stage.addEventListener("dblclick", () => setZoom(zoom > 1 ? 1 : 2));

  /* ── Sound button ─────────────────────────────────────────────────────── */

  soundBtn.addEventListener("click", () => {
    wantsSound = !wantsSound;
    if (wantsSound) setActive(controller, true);
    applySound();
  });

  /* ── The expanded stage ───────────────────────────────────────────────── */

  const paintTheater = (open) => {
    reel.classList.toggle("is-theater", open);
    expandBtn.setAttribute("aria-label", open ? "Close the expanded view" : "Expand");
    if (open) document.documentElement.classList.add("theater-open");
    else if (!document.querySelector(".reel.is-theater")) {
      document.documentElement.classList.remove("theater-open");
    }
  };

  expandBtn.addEventListener("click", () => {
    const open = !reel.classList.contains("is-theater");
    if (open) {
      for (const other of players) {
        if (other.reel !== reel) other.paintTheater(false);
      }
      setActive(controller, true);
    } else {
      queuePick();
    }
    paintTheater(open);
  });

  // The dim backdrop belongs to the reel itself, so a click that misses the
  // player (and the control row inside it) closes the expanded view.
  reel.addEventListener("click", (event) => {
    if (!reel.classList.contains("is-theater")) return;
    const target = event.target;
    if (target instanceof Element && target.closest(".reel-player")) return;
    paintTheater(false);
    queuePick();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && reel.classList.contains("is-theater")) {
      paintTheater(false);
      queuePick();
    }
  });

  /* ── The controller the picker talks to ───────────────────────────────── */

  const controller = {
    reel,
    start,
    stop,
    listen: playWithSound,
    silence: () => {
      stopFade();
      video.muted = true;
      video.volume = 1;
      paintSound();
    },
    paintSound,
    paintTheater,
    askedToPause: () => pausedByReader,
  };
  players.push(controller);
}

// The section may already be on screen (a #computer-use link, a reload).
queuePick();
