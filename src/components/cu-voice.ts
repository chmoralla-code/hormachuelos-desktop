/**
 * The voice-over for computer use inside the preview window.
 *
 * When the agent drives the PC itself, the takeover frame (overlay.ts) reads
 * its captions aloud. When it drives the preview window instead - the
 * browser_* tools, inside the app - there is no frame, so the main window
 * reads the same lines here. Nothing else ever talks: a run that is only
 * chatting or editing files stays silent.
 */

import { spokenText, voiceOverOn } from "./cu-captions";

/** Female voices, best first, as the frame picks them (overlay.ts). */
const FEMALE_VOICES = [/aria/i, /jenny/i, /ava/i, /emma/i, /michelle/i, /sonia/i, /libby/i, /natasha/i, /clara/i, /zira/i, /hazel/i, /susan/i, /catherine/i, /linda/i, /heera/i];

let voice: SpeechSynthesisVoice | null = null;
let speaking = false;

function pickVoice() {
  if (!("speechSynthesis" in window)) return;
  const english = window.speechSynthesis.getVoices().filter((candidate) => /^en/i.test(candidate.lang));
  const natural = english.filter((candidate) => /natural|online/i.test(candidate.name));
  for (const pool of [natural, english]) {
    for (const pattern of FEMALE_VOICES) {
      const found = pool.find((candidate) => pattern.test(candidate.name));
      if (found) {
        voice = found;
        return;
      }
    }
  }
  voice = null;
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

/** Read one preview-window caption aloud, replacing the one being read. */
export function speakPreviewLine(text: string): void {
  if (!("speechSynthesis" in window) || !voiceOverOn() || !text) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  if (!voice) pickVoice();
  const utterance = new SpeechSynthesisUtterance(spokenText(text));
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang;
  } else {
    utterance.pitch = 1.2;
  }
  utterance.rate = 1.05;
  utterance.onend = () => {
    speaking = false;
  };
  speaking = true;
  synth.speak(utterance);
}

/** The run ended or was stopped: the voice stops with it. */
export function stopPreviewVoice(): void {
  if (!speaking || !("speechSynthesis" in window)) return;
  speaking = false;
  window.speechSynthesis.cancel();
}
