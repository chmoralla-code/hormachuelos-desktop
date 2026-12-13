
import { invoke } from "@tauri-apps/api/core";
import { IS_MAC } from "./platform";
import { applyCuLook } from "./components/cu-look";
import { isCaptionKey, isVoiceKey, readCaption, spokenText, voiceOverOn } from "./components/cu-captions";

interface CursorState {
  engaged: boolean;
  x: number;
  y: number;
  clicks: number;
  clickX: number;
  clickY: number;
  /** A screen picture is about to be taken (Linux, Mac): hide, then say so. */
  quiet: boolean;
  /** The owner's phone is controlling the computer: the banner to show. */
  phone?: string | null;
}

/** One screen, in true screen pixels from the frame's corner. */
interface ScreenBox {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

const arrow = document.getElementById("arrow") as HTMLElement;
const ring = document.getElementById("ring") as HTMLElement;
const ripple = document.getElementById("ripple") as HTMLElement;
const stage = document.getElementById("stage") as HTMLElement;
const globalRim = document.getElementById("rim") as HTMLElement;
const pill = document.getElementById("pill") as HTMLElement;
const caption = document.getElementById("caption") as HTMLElement;
const captionText = document.getElementById("caption-text") as HTMLElement;

/** The arrow's tip sits 15x9 px inside the 66 px picture of it. */
const TIP_X = 15;
const TIP_Y = 9;

/** How often the pointer's position is asked for. The .22s glide covers the gaps. */
const POLL_MS = 50;

/** How often the desk's layout is re-read: every ~2 seconds (40 x 50 ms). */
const LAYOUT_TICKS = 40;

/** The vignette's depth: a tenth of a screen's short side, within bounds. */
function edgeFor(width: number, height: number): string {
  const short = Math.min(width, height);
  return `${Math.round(Math.min(160, Math.max(48, short * 0.1)))}px`;
}

/** Every vignette on the page, the single-screen one included. */
function rims(): HTMLElement[] {
  return [globalRim, ...Array.from(stage.querySelectorAll<HTMLElement>(".screen-rim"))];
}

/**
 * Play the takeover: the dark closes in from past the screen's edge. Called
 * each time the agent takes the wheel, and whenever the frame comes back into
 * view, so the user always sees the moment the machine changes hands.
 */
function playTakeover() {
  // The run that takes the wheel may be another model's: wear its colours.
  applyCuLook();
  for (const rim of rims()) {
    rim.classList.remove("takeover");
    // Reading layout restarts the animation on the next frame.
    void rim.offsetWidth;
    rim.classList.add("takeover");
  }
}

let lastClicks = 0;
let lastEngaged = false;
let engagedNow = false;
let ticks = 0;
let placedKey = "";
/** The phone session's banner, empty while the frame is the AI's. */
let phoneBanner = "";
const PILL_AI = pill.innerHTML;

function css(value: number): number {
  return IS_MAC ? value : value / (window.devicePixelRatio || 1);
}

// macOS lets only the front app hide the pointer, so on a Mac the real one
// stays and the page rings it instead of drawing a second arrow beside it.
if (IS_MAC) arrow.style.display = "none";

function place(element: HTMLElement, x: number, y: number) {
  element.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
}

/**
 * Draw the sign on every screen the desk has.
 *
 * One screen is the whole frame, exactly as before. Two or more get a rim and
 * a small name tag each, and the panic pill rides inside the main screen's
 * frame - so on a desk the agent can reach in every direction, the user can
 * still see, on each screen, that the machine is under the agent's hands.
 */
function drawScreens(physical: ScreenBox[]) {
  const list = physical.map((screen) => ({
    ...screen,
    x: css(screen.x),
    y: css(screen.y),
    width: css(screen.width),
    height: css(screen.height)
  }));
  const key =
    `${window.devicePixelRatio}|` +
    list
      .map((screen) => `${screen.label}:${screen.x},${screen.y},${screen.width},${screen.height}`)
      .join("|");
  if (key === placedKey) {
    return;
  }
  placedKey = key;
  stage.replaceChildren();
  // The pill belongs to whatever frame is drawn; put it back under the body so
  // a failed or empty layout still shows it in the old place.
  document.body.appendChild(pill);
  document.body.appendChild(caption);

  if (list.length <= 1) {
    globalRim.style.display = "";
    const only = list[0];
    globalRim.style.setProperty(
      "--edge",
      only
        ? edgeFor(only.width, only.height)
        : edgeFor(window.innerWidth, window.innerHeight)
    );
    return;
  }
  globalRim.style.display = "none";
  const main = list.find((screen) => screen.primary) ?? list[0];
  for (const screen of list) {
    const frame = document.createElement("div");
    frame.className = "screen";
    frame.style.left = `${screen.x}px`;
    frame.style.top = `${screen.y}px`;
    frame.style.width = `${screen.width}px`;
    frame.style.height = `${screen.height}px`;
    const rim = document.createElement("div");
    // A frame drawn while the agent already has the wheel joins in settled.
    rim.className = "screen-rim takeover";
    rim.style.setProperty("--edge", edgeFor(screen.width, screen.height));
    frame.appendChild(rim);
    const tag = document.createElement("div");
    tag.className = "screen-tag";
    // During a phone session every screen carries the banner: the pill on the
    // main one, the tag on the rest.
    tag.textContent = phoneBanner || screen.label;
    if (!(phoneBanner && screen === main)) frame.appendChild(tag);
    if (screen === main) {
      frame.appendChild(pill);
      frame.appendChild(caption);
    }
    stage.appendChild(frame);
  }
}

async function refreshScreens() {
  const layout = await invoke<{ screens: ScreenBox[] }>("cu_screens").catch(() => null);
  if (layout) {
    drawScreens(layout.screens ?? []);
  }
}

/** The click ring: 60 px of white, scaling out and fading, once per click. */
function pulse(x: number, y: number) {
  ripple.style.left = `${Math.round(x)}px`;
  ripple.style.top = `${Math.round(y)}px`;
  ripple.animate(
    [
      { transform: "scale(.35)", opacity: 0.9 },
      { transform: "scale(2.8)", opacity: 0 }
    ],
    { duration: 620, easing: "cubic-bezier(.22,.61,.36,1)" }
  );
}

let quietState: "shown" | "hiding" | "hidden" = "shown";

function quiet(on: boolean) {
  const root = document.documentElement;
  if (!on) {
    if (quietState !== "shown") root.style.opacity = "";
    quietState = "shown";
    return;
  }
  if (quietState === "hidden") {
    void invoke("cu_quiet").catch(() => {});
    return;
  }
  if (quietState === "hiding") return;
  quietState = "hiding";
  root.style.opacity = "0";
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (quietState !== "hiding") return;
      quietState = "hidden";
      void invoke("cu_quiet").catch(() => {});
    });
  });
}

function apply(state: CursorState) {
  quiet(state.quiet);
  const phone = state.phone ?? "";
  if (phone !== phoneBanner) {
    phoneBanner = phone;
    // Its own colour and no drawn pointer: the real cursor stays, and the
    // person at the desk must never mistake the phone for the AI.
    document.documentElement.toggleAttribute("data-phone", Boolean(phone));
    if (phone) pill.textContent = phone;
    else pill.innerHTML = PILL_AI;
    placedKey = "";
    void refreshScreens();
    if (phone) playTakeover();
  }
  if (state.engaged && !lastEngaged) {
    playTakeover();
  }
  // The wheel was handed back mid-sentence: the voice stops with it, exactly
  // as it does when a run ends. A line still on screen fades on its own.
  if (!state.engaged && lastEngaged) {
    stopSpeaking();
  }
  lastEngaged = state.engaged;
  engagedNow = state.engaged;
  const x = css(state.x);
  const y = css(state.y);
  place(arrow, x - TIP_X, y - TIP_Y);
  place(ring, x, y);
  if (state.clicks > lastClicks) {
    lastClicks = state.clicks;
    pulse(css(state.clickX), css(state.clickY));
  }
}

async function tick() {
  const state = await invoke<CursorState>("cu_cursor").catch(() => null);
  if (state) apply(state);
  ticks += 1;
  if (ticks % LAYOUT_TICKS === 1) {
    await refreshScreens();
  }
}

// The system cursor may only be hidden once this page has painted: until then
// the app's own pointer is the only pointer the user would have on screen.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    void invoke("cu_ready").catch(() => {});
  });
});

// A hidden window's timers are throttled, so a run that let go and took the
// wheel again may never be seen as "not engaged" in between. The frame coming
// back into view is the other sure sign of a takeover.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    playTakeover();
  }
});

/** A line older than this is from a run that went quiet: it is not shown. */
const CAPTION_STALE_MS = 45_000;

/**
 * Reading pace. Narrations can follow each other within a second, so one is
 * not replaced the moment the next arrives: each stays long enough to read,
 * about three and a half words a second. Only the newest waits - anything in
 * between is skipped - so the caption stays close to the screen.
 */
const CAPTION_MIN_MS = 2_500;
const CAPTION_MAX_MS = 9_000;
const CAPTION_MS_PER_WORD = 280;

/** A line being read aloud stays up until it is said, up to this long. */
const CAPTION_SPEECH_MAX_MS = 15_000;

/**
 * Female voices, best first: Windows' natural (online) voices, then the voices
 * Windows installs itself. Matched by name among the English voices.
 */
const FEMALE_VOICES = [/aria/i, /jenny/i, /ava/i, /emma/i, /michelle/i, /sonia/i, /libby/i, /natasha/i, /clara/i, /zira/i, /hazel/i, /susan/i, /catherine/i, /linda/i, /heera/i];

let voiceOver: SpeechSynthesisVoice | null = null;

function pickVoice() {
  if (!("speechSynthesis" in window)) return;
  const english = window.speechSynthesis.getVoices().filter((voice) => /^en/i.test(voice.lang));
  const natural = english.filter((voice) => /natural|online/i.test(voice.name));
  for (const pool of [natural, english]) {
    for (const pattern of FEMALE_VOICES) {
      const found = pool.find((voice) => pattern.test(voice.name));
      if (found) {
        voiceOver = found;
        return;
      }
    }
  }
  voiceOver = null;
}

function speak(text: string) {
  if (!("speechSynthesis" in window) || !voiceOverOn()) return;
  if (!engagedNow) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  if (!voiceOver) pickVoice();
  const utterance = new SpeechSynthesisUtterance(spokenText(text));
  if (voiceOver) {
    utterance.voice = voiceOver;
    utterance.lang = voiceOver.lang;
  } else {
    // No female voice installed: the default voice, pitched a little higher.
    utterance.pitch = 1.2;
  }
  utterance.rate = 1.05;
  synth.speak(utterance);
}

function stopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

if ("speechSynthesis" in window) {
  pickVoice();
  // Older WebKit (macOS 10.15 Safari) has speechSynthesis but no
  // addEventListener on it; using it unguarded crashes the whole app at start.
  const synth = window.speechSynthesis;
  if (typeof synth.addEventListener === "function") {
    synth.addEventListener("voiceschanged", pickVoice);
  } else if ("onvoiceschanged" in synth) {
    synth.onvoiceschanged = pickVoice;
  }
}

let shownText = "";
let shownSince = 0;
let waitingText = "";
/** The run stopped captioning: finish the line on screen, then fade. */
let captionsEnded = true;

function holdFor(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.min(CAPTION_MAX_MS, Math.max(CAPTION_MIN_MS, 600 + words * CAPTION_MS_PER_WORD));
}

/** The gap between one word's fade-in and the next: a line reads as spoken. */
const CAPTION_WORD_MS = 45;

function renderCaption(text: string) {
  // Each word is its own span, fading in a moment after the one before.
  const words = text.split(/\s+/).filter(Boolean);
  const nodes: Node[] = [];
  words.forEach((word, index) => {
    const span = document.createElement("span");
    span.className = "w";
    span.textContent = word;
    span.style.animationDelay = `${Math.min(index, 40) * CAPTION_WORD_MS}ms`;
    nodes.push(span);
    if (index < words.length - 1) nodes.push(document.createTextNode(" "));
  });
  captionText.replaceChildren(...nodes);
  caption.classList.add("is-on");
  speak(text);
}

/** Take in the narration the chat stored. */
function showCaption() {
  const current = readCaption();
  if (!current || Date.now() - current.at > CAPTION_STALE_MS) {
    // The run ended or was stopped: the voice stops with it.
    if (!captionsEnded) stopSpeaking();
    captionsEnded = true;
    waitingText = "";
    pumpCaptions();
    return;
  }
  captionsEnded = false;
  if (current.text !== shownText) waitingText = current.text;
  pumpCaptions();
}

/** Show the waiting narration once the one on screen has been up long enough. */
function pumpCaptions() {
  const now = Date.now();
  if (shownText && now - shownSince < holdFor(shownText)) return;
  // The line being read aloud is finished before the next one comes.
  const speaking = "speechSynthesis" in window && window.speechSynthesis.speaking;
  if (shownText && speaking && now - shownSince < CAPTION_SPEECH_MAX_MS) return;
  if (waitingText) {
    // A line only goes up under a takeover: the frame is the reason it is
    // read at all. The wheel is handed over a beat after a run's first step
    // is written, so the opening line waits here - a fifth of a second, at
    // most - instead of being rendered with no voice behind it.
    if (!engagedNow) return;
    shownText = waitingText;
    shownSince = now;
    waitingText = "";
    renderCaption(shownText);
    return;
  }
  if (captionsEnded && shownText) {
    caption.classList.remove("is-on");
    shownText = "";
  }
}

globalRim.style.setProperty("--edge", edgeFor(window.innerWidth, window.innerHeight));

// The chat writes the driving model's look to the shared storage; follow it.
applyCuLook();
window.addEventListener("storage", (event) => {
  applyCuLook();
  if (isCaptionKey(event.key)) showCaption();
  // Muted from the app while a line is being read: it stops right there.
  if (isVoiceKey(event.key) && !voiceOverOn()) stopSpeaking();
});
showCaption();
window.setInterval(pumpCaptions, 200);
// A line that goes stale (a run that stopped without a word) fades on its own.
window.setInterval(() => {
  const current = readCaption();
  if (!current || Date.now() - current.at > CAPTION_STALE_MS) showCaption();
}, 5_000);

window.setInterval(() => void tick(), POLL_MS);
