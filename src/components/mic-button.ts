/**
 * The composer's microphone button: press and hold to record, let go to put
 * the words in the box. A quick click toggles hands-free recording instead
 * (click again to stop, or pause for a few seconds). Language detection and
 * cloud transcription tier switching happen automatically behind the scenes.
 *
 * Visual flow (inline, zero floating popup):
 *   Idle        -> outlined mic, 2-line hover tooltip
 *   Connecting  -> cool-blue tile + solid blue mic -> thin blue spinner,
 *                  composer placeholder "Connecting...", inline dots scroll in
 *   Listening   -> cool-blue tile + solid blue mic, "Listening..." placeholder,
 *                  16-bar right-to-left waveform, "Stop dictation" tooltip,
 *                  live words stream straight into the box in italic muted gray
 *   Finalized   -> single-frame snap to crisp upright text, waveform gone,
 *                  outlined mic back
 */
import "./mic-button.css";
import type { Dictation, DictationState, SpokenHandler } from "./dictation";
import {
  getDictationSettings,
  hotkeyShortLabel,
  onDictationSettingsChange
} from "./dictation-settings";
import { icon } from "./icons";
import { warmCloudSpeech } from "./cloud-speech";
import { onLocalWhisperDownload } from "./local-whisper";
import { createMicWave } from "./mic-live";

/** A press shorter than this is a click-to-toggle, not a hold. */
const HOLD_MS = 320;
/** Delay before swapping the initial solid blue mic to the thin spinner while connecting. */
const CONNECT_SPIN_MS = 180;

const SVG_NS = "http://www.w3.org/2000/svg";

function makeSolidMicIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "17");
  svg.setAttribute("height", "17");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");

  const capsule = document.createElementNS(SVG_NS, "rect");
  capsule.setAttribute("x", "9");
  capsule.setAttribute("y", "2");
  capsule.setAttribute("width", "6");
  capsule.setAttribute("height", "11");
  capsule.setAttribute("rx", "3");
  capsule.setAttribute("fill", "currentColor");

  const stand = document.createElementNS(SVG_NS, "path");
  stand.setAttribute("d", "M19 10v1a7 7 0 0 1-14 0v-1M12 18v4M8 22h8");
  stand.setAttribute("stroke", "currentColor");
  stand.setAttribute("stroke-width", "1.9");
  stand.setAttribute("stroke-linecap", "round");
  stand.setAttribute("stroke-linejoin", "round");

  svg.append(capsule, stand);
  return svg;
}

function makeSpinnerIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "17");
  svg.setAttribute("height", "17");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("class", "mic-spinner");
  svg.setAttribute("aria-hidden", "true");

  const track = document.createElementNS(SVG_NS, "circle");
  track.setAttribute("cx", "12");
  track.setAttribute("cy", "12");
  track.setAttribute("r", "7.5");
  track.setAttribute("stroke", "currentColor");
  track.setAttribute("stroke-width", "1.8");
  track.setAttribute("opacity", "0.26");

  const arc = document.createElementNS(SVG_NS, "path");
  arc.setAttribute("d", "M12 4.5a7.5 7.5 0 0 1 7.2 5.4");
  arc.setAttribute("stroke", "currentColor");
  arc.setAttribute("stroke-width", "2");
  arc.setAttribute("stroke-linecap", "round");

  svg.append(track, arc);
  return svg;
}

export function wireMicButton(
  button: HTMLButtonElement,
  dictation: Dictation & {
    onState(handler: (state: DictationState) => void): void;
    onLevel(handler: (level: number) => void): void;
    onWords(handler: SpokenHandler): void;
  },
  onText: SpokenHandler
): { dispose(): void; keyHold(): void } {
  button.removeAttribute("title");
  button.setAttribute("aria-label", "Microphone - press and hold to record, or click once for hands-free");

  const tip = document.createElement("div");
  tip.className = "mic-tip";
  tip.hidden = true;
  const tipMain = document.createElement("div");
  tipMain.className = "mic-tip-main";
  const tipSub = document.createElement("div");
  tipSub.className = "mic-tip-sub";
  tip.append(tipMain, tipSub);
  document.body.appendChild(tip);

  const composer = button.closest<HTMLElement>(".composer");
  const controls = button.closest<HTMLElement>(".composer-controls");
  const spacer = controls?.querySelector<HTMLElement>(".composer-spacer") ?? null;
  const input = composer?.querySelector<HTMLTextAreaElement>(".composer-input") ?? null;
  const wave = createMicWave(controls ?? composer ?? document.body, spacer ? spacer.nextSibling : button);

  let micState: DictationState = false;
  let iconKind: "idle" | "solid" | "spinner" = "idle";
  let hovering = false;
  let pressedAt = 0;
  let holding = false;
  let downloading = false;
  let savedPlaceholder: string | null = null;
  let connectSpinTimer = 0;

  const setIcon = (kind: "idle" | "solid" | "spinner") => {
    if (iconKind === kind) return;
    iconKind = kind;
    button.textContent = "";
    if (kind === "solid") button.appendChild(makeSolidMicIcon());
    else if (kind === "spinner") button.appendChild(makeSpinnerIcon());
    else button.appendChild(icon("mic", 17));
  };

  const clearConnectSpin = () => {
    if (connectSpinTimer) {
      window.clearTimeout(connectSpinTimer);
      connectSpinTimer = 0;
    }
  };

  const restorePlaceholder = () => {
    if (input && savedPlaceholder !== null) {
      input.placeholder = savedPlaceholder;
    }
    savedPlaceholder = null;
  };

  const syncListeningPlaceholder = () => {
    if (!input) return;
    if (micState === "connecting") {
      input.placeholder = "Connecting...";
    } else if (micState === "recording") {
      input.placeholder = downloading ? "Getting speech model..." : "Listening...";
    }
  };

  const placeTip = () => {
    const settings = getDictationSettings();
    let main = "";
    let sub = "";
    if (micState === false) {
      main =
        settings.globalHotkey !== "off"
          ? `Hold to record (${hotkeyShortLabel(settings.globalHotkey)} in any app)`
          : "Press and hold to record (Ctrl+M)";
      sub = "Click once or press Ctrl+M for hands-free · Auto language";
    } else if (micState === "connecting" || micState === "recording") {
      main = "Stop dictation (Ctrl+M)";
      sub = "";
    }

    tipMain.textContent = main;
    tipSub.textContent = sub;
    tipSub.hidden = !sub;

    const showTip = hovering && !holding && Boolean(main);
    tip.hidden = !showTip;
    if (tip.hidden) return;
    const box = button.getBoundingClientRect();
    const width = tip.offsetWidth;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, box.right - width + 8));
    tip.style.left = `${left}px`;
    tip.style.top = `${box.top - tip.offsetHeight - 10}px`;
  };

  const stopDownloadWatch = onLocalWhisperDownload((on) => {
    downloading = on;
    syncListeningPlaceholder();
    placeTip();
  });
  const stopSettingsWatch = onDictationSettingsChange(() => placeTip());

  dictation.onState((state) => {
    const prev = micState;
    micState = state;
    clearConnectSpin();

    button.classList.toggle("is-connecting", state === "connecting");
    button.classList.toggle("is-live", state === "recording");
    button.classList.toggle("is-busy", state === "busy");

    if (state === "connecting") {
      if (prev === false && input) {
        savedPlaceholder = input.placeholder;
      }
      composer?.classList.add("is-dictating");
      syncListeningPlaceholder();
      input?.focus();
      setIcon("solid");
      connectSpinTimer = window.setTimeout(() => {
        connectSpinTimer = 0;
        if (micState === "connecting") setIcon("spinner");
      }, CONNECT_SPIN_MS);
      wave.start();
      button.setAttribute("aria-label", "Stop dictation");
    } else if (state === "recording") {
      if (prev === false && input) {
        savedPlaceholder = input.placeholder;
      }
      composer?.classList.add("is-dictating");
      syncListeningPlaceholder();
      setIcon("solid");
      wave.start();
      button.setAttribute("aria-label", "Stop dictation");
    } else if (state === "busy") {
      wave.stop();
      setIcon("spinner");
      button.setAttribute("aria-label", "Finishing dictation");
    } else {
      wave.stop();
      setIcon("idle");
      composer?.classList.remove("is-dictating");
      input?.classList.remove("is-dictating-live");
      restorePlaceholder();
      button.setAttribute("aria-label", "Microphone - press and hold to record, or click once for hands-free");
    }
    placeTip();
  });

  dictation.onLevel((level) => {
    button.style.setProperty("--mic-level", String(level));
    wave.level(level);
  });

  dictation.onWords((text, final) => {
    if (!input) return;
    if (final) {
      input.classList.remove("is-dictating-live");
    } else if (text.trim()) {
      input.classList.add("is-dictating-live");
    }
  });

  button.addEventListener("mouseenter", () => {
    hovering = true;
    placeTip();
    warmCloudSpeech();
  });
  button.addEventListener("mouseleave", () => {
    hovering = false;
    placeTip();
  });
  // The box keeps its caret and selection: the words go where the caret was.
  button.addEventListener("mousedown", (event) => event.preventDefault());

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (dictation.recording) {
      // Active hands-free recording: this click stops it immediately.
      dictation.stop();
      return;
    }
    if (button.classList.contains("is-busy")) return;
    button.setPointerCapture(event.pointerId);
    pressedAt = performance.now();
    holding = true;
    placeTip();
    dictation.start(onText, { hold: true });
  });
  const release = () => {
    if (!holding) return;
    holding = false;
    if (performance.now() - pressedAt < HOLD_MS) {
      // A quick click, not a hold: keep listening hands-free until clicked again or quiet.
      dictation.letGo();
      placeTip();
      return;
    }
    dictation.stop();
    placeTip();
  };
  button.addEventListener("pointerup", release);
  button.addEventListener("pointercancel", release);
  // The click event would otherwise reach older handlers; the pointer events own it.
  button.addEventListener("click", (event) => event.preventDefault());

  return {
    keyHold() {
      /* kept for hotkey callers; state & placeholder are handled uniformly */
    },
    dispose() {
      clearConnectSpin();
      stopDownloadWatch();
      stopSettingsWatch();
      restorePlaceholder();
      wave.dispose();
      tip.remove();
    }
  };
}
