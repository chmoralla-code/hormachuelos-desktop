// Speaking into the composer: the microphone button streams live 16 kHz mono
// PCM audio directly to a speech recognizer so words appear and self-correct
// continuously as you speak. Nothing leaves the PC unless Windows Live is off
// and the local speech model cannot run (in which case the server's `media`
// function catches it).
//
// Who hears it, first that can:
// 1. Windows' own recognizer, when its "Online speech recognition" switch is
//    on (speech.rs): the words follow the voice with almost no delay.
// 2. Whisper / Parakeet on this computer (local-whisper.ts): free, nothing
//    leaves the PC, with incremental caching for snappy realtime updates.
// 3. The server's `media` function, only when the local model cannot run.

import { listen } from "@tauri-apps/api/event";
import { api } from "../ipc";
import { startCloudSpeech, polishCloudSpeech, type CloudSpeechSession } from "./cloud-speech";
import { cleanDictationText } from "./dictation-cleanup";
import { getDictationSettings, onDictationSettingsChange } from "./dictation-settings";
import {
  hasLocalWhisperCache,
  hearLocally,
  localWhisperCadenceMs,
  warmLocalWhisper
} from "./local-whisper";
import { showToast } from "./toast";
import { IS_WINDOWS } from "../platform";

/** A recording longer than this is stopped and finalized: a minute of speech is plenty. */
const MAX_SECONDS = 60;
/** Quiet time after the user stops speaking that ends hands-free recording by itself. */
const SILENCE_MS = 4500;
/** Never stop on silence before this: a pause to think is not the end. */
const MIN_SECONDS = 0.8;
/**
 * Loudness (RMS over ~250 ms, 0..1) under which a moment counts as quiet, at
 * the least. Measured on a laptop microphone: a still room stays under 0.013
 * (single clicks peak far higher, but only for a frame), speech sits at
 * 0.034-0.07. A louder room raises the line to three times its quiet level.
 */
const QUIET_RMS = 0.016;
/** Before any speech, a hands-free take waits this long for the user to start. */
const WAIT_FOR_SPEECH_MS = 8000;
/** Minimum voiced audio for a real take (prevents accidental tap hallucinations). */
const MIN_VOICED_MS = 240;
/** Voiced floor before firing the first live preview pass. */
const LIVE_MIN_SECONDS = 0.28;
/**
 * Wait just over half a second of real speech before the first preview pass:
 * fast enough to feel snappy while short-clip trailing padding prevents
 * Parakeet from guessing words out of a clipped first syllable.
 */
const LIVE_MIN_VOICED_MS = 520;
/** Target sample rate for all speech engines (16 kHz mono). */
const WAV_RATE = 16000;
/** Rolling prefix commit locks in finished clauses every ~4.5s so live passes stay fast. */
const COMMIT_AFTER_SAMPLES = Math.round(4.5 * WAV_RATE);
const COMMIT_PAUSE_MS = 260;
const COMMIT_OVERLAP_SAMPLES = Math.round(0.3 * WAV_RATE);

const PCM_WORKLET_NAME = "horma-pcm16k";
const PCM_WORKLET_SOURCE = `
class HormaPcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / ${WAV_RATE};
    this.phase = 0;
    this.prev = 0;
    this.hasPrev = false;
    this.buf = new Float32Array(1024);
    this.fill = 0;
    this.port.onmessage = () => this.flush();
  }
  flush() {
    if (this.fill > 0) {
      const slice = this.buf.slice(0, this.fill);
      this.fill = 0;
      this.port.postMessage(slice, [slice.buffer]);
    }
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input || input.length === 0) return true;
    const len = input.length;
    if (Math.abs(this.ratio - 1) < 0.001) {
      for (let i = 0; i < len; i++) {
        this.buf[this.fill++] = input[i];
        if (this.fill === this.buf.length) {
          const out = this.buf;
          this.buf = new Float32Array(1024);
          this.fill = 0;
          this.port.postMessage(out, [out.buffer]);
        }
      }
      return true;
    }
    let pos = this.phase;
    while (pos < len) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const s0 = i0 < 0 ? (this.hasPrev ? this.prev : input[0]) : input[i0];
      const i1 = i0 + 1;
      const s1 = i1 >= len ? input[len - 1] : i1 < 0 ? (this.hasPrev ? this.prev : input[0]) : input[i1];
      this.buf[this.fill++] = s0 + (s1 - s0) * frac;
      if (this.fill === this.buf.length) {
        const out = this.buf;
        this.buf = new Float32Array(1024);
        this.fill = 0;
        this.port.postMessage(out, [out.buffer]);
      }
      pos += this.ratio;
    }
    this.phase = pos - len;
    this.prev = input[len - 1];
    this.hasPrev = true;
    return true;
  }
}
registerProcessor("${PCM_WORKLET_NAME}", HormaPcm16kProcessor);
`;

let cachedWorkletUrl: string | null = null;
let workletBlocked = false;

function workletBlobUrl(): string {
  if (!cachedWorkletUrl) {
    cachedWorkletUrl = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" }));
  }
  return cachedWorkletUrl;
}

function downsampleMono(
  input: Float32Array,
  inRate: number,
  state: { phase: number; prev: number; hasPrev: boolean }
): Float32Array {
  if (Math.abs(inRate - WAV_RATE) < 1) return new Float32Array(input);
  const ratio = inRate / WAV_RATE;
  const len = input.length;
  const out = new Float32Array(Math.max(1, Math.ceil((len - state.phase) / ratio)));
  let count = 0;
  let pos = state.phase;
  while (pos < len && count < out.length) {
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const s0 = i0 < 0 ? (state.hasPrev ? state.prev : input[0]) : input[i0];
    const i1 = i0 + 1;
    const s1 = i1 >= len ? input[len - 1] : i1 < 0 ? (state.hasPrev ? state.prev : input[0]) : input[i1];
    out[count++] = s0 + (s1 - s0) * frac;
    pos += ratio;
  }
  state.phase = pos - len;
  state.prev = input[len - 1];
  state.hasPrev = true;
  return count === out.length ? out : out.slice(0, count);
}

function flattenPcm(chunks: readonly Float32Array[], totalSamples: number, startSample = 0): Float32Array {
  const from = Math.max(0, Math.min(startSample, totalSamples));
  const out = new Float32Array(Math.max(0, totalSamples - from));
  let skipped = 0;
  let offset = 0;
  for (const chunk of chunks) {
    const end = skipped + chunk.length;
    if (end <= from) {
      skipped = end;
      continue;
    }
    const sliceFrom = Math.max(0, from - skipped);
    const slice = sliceFrom > 0 ? chunk.subarray(sliceFrom) : chunk;
    const remaining = out.length - offset;
    if (remaining <= 0) break;
    if (slice.length > remaining) {
      out.set(slice.subarray(0, remaining), offset);
      offset += remaining;
      break;
    }
    out.set(slice, offset);
    offset += slice.length;
    skipped = end;
  }
  return offset === out.length ? out : out.subarray(0, offset);
}

function normWord(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/** Joins a committed prefix with overlapping tail recognition, trimming up to 6 duplicated seam words. */
function mergeCommitted(prefix: string, tailText: string): string {
  const cleanPrefix = prefix.trim();
  const cleanTail = tailText.trim();
  if (!cleanPrefix) return cleanTail;
  if (!cleanTail) return cleanPrefix;
  const pWords = cleanPrefix.split(/\s+/);
  const tWords = cleanTail.split(/\s+/);
  const maxOverlap = Math.min(6, pWords.length, tWords.length);
  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    let matched = true;
    for (let i = 0; i < overlap; i += 1) {
      const left = normWord(pWords[pWords.length - overlap + i]);
      const right = normWord(tWords[i]);
      if (!left || left !== right) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const rest = tWords.slice(overlap).join(" ");
      return rest ? `${cleanPrefix} ${rest}` : cleanPrefix;
    }
  }
  return `${cleanPrefix} ${cleanTail}`;
}

/** `final` is false for the live words while recording, true for the last pass. */
export type SpokenHandler = (text: string, final: boolean) => void;

export type DictationState = false | "connecting" | "recording" | "busy";

export interface Dictation {
  /**
   * Start recording; `onText` gets live words as you speak and a cleaned final pass.
   * Held (`hold: true`) never stops on silence; clicking lets go after HOLD_MS.
   */
  start(onText: SpokenHandler, options?: { hold?: boolean; external?: boolean }): void;
  /** A press turned out to be a click: keep recording, ending on silence. */
  letGo(): void;
  /** Stop now and finish transcribing what was said. */
  stop(): void;
  /** Throw the recording away without sending it. */
  cancel(): void;
  /** True while the microphone is live. */
  readonly recording: boolean;
}

/** Play a soft, subtle tone when dictation starts listening or stops. */
export function playDictationChime(kind: "start" | "stop") {
  if (!getDictationSettings().chime) return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    const now = ctx.currentTime;
    const f0 = kind === "start" ? 930 : 748;
    const f1 = kind === "start" ? 985 : 712;
    const duration = kind === "start" ? 0.145 : 0.135;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f1, now + duration * 0.72);
    gain.gain.setValueAtTime(0.0008, now);
    gain.gain.linearRampToValueAtTime(0.042, now + 0.016);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.015);
    osc.onended = () => void ctx.close().catch(() => {});
  } catch {
    /* silent fallback if audio output is restricted */
  }
}

type StopReason = "user" | "silence" | "limit" | "cancel";

/**
 * One microphone, bound to one button. `onState` is called whenever the button
 * should change: false = idle, "connecting" = opening mic/engine,
 * "recording" = live, "busy" = finishing last words.
 */
export function createDictation(): Dictation & {
  onState(handler: (state: DictationState) => void): void;
  onLevel(handler: (level: number) => void): void;
  onWords(handler: SpokenHandler): void;
} {
  let stateHandler: (state: DictationState) => void = () => {};
  let levelHandler: (level: number) => void = () => {};
  let wordsHandler: SpokenHandler = () => {};
  let recordingActive = false;
  let stream: MediaStream | null = null;
  let audio: AudioContext | null = null;
  let captureNode: AudioNode | null = null;
  let muteNode: GainNode | null = null;
  let pcmChunks: Float32Array[] = [];
  let pcmSamples = 0;
  let reason: StopReason = "user";
  let startedAt = 0;
  let onText: SpokenHandler | null = null;
  /** Counts takes, so a new recording invalidates any previous run and resets worker cache. */
  let take = 0;
  /** Increments when stopping a live loop so in-flight live passes cannot overwrite the final pass. */
  let liveGen = 0;
  let liveBusy = false;
  let liveTimer = 0;
  /** The last words shown live, kept when the final pass hears nothing. */
  let liveText = "";
  let held = false;
  let externalTake = false;
  /** How long the take has held speech: a take with almost none is dropped. */
  let voicedMs = 0;
  let lastSpokenSample = 0;
  let lastSpokenAt = 0;
  let lastPassSample = 0;
  let committedPrefix = "";
  let committedSample = 0;
  let lastPrefixLen = 0;
  /** The microphone is being opened: no capture graph yet, but a take is under way. */
  let opening = false;
  let stopWhenOpen = false;
  let cloudSession: CloudSpeechSession | null = null;
  /** A Windows-recognizer take is under way, and when its words last changed. */
  let winActive = false;
  let winHeardAt = 0;
  let winTimer = 0;
  let winSafety = 0;
  let winListenReady: Promise<void> | null = null;
  let winPrivacyDenied = false;
  let winHasRealLevel = false;
  let winMicStream: MediaStream | null = null;
  let winMicAudio: AudioContext | null = null;
  let privacyTold = false;

  onDictationSettingsChange((settings) => {
    if (settings.engine === "windows") winPrivacyDenied = false;
  });

  const setState = (state: DictationState) => stateHandler(state);

  const releaseCapture = () => {
    recordingActive = false;
    window.clearTimeout(liveTimer);
    liveTimer = 0;
    try {
      captureNode?.disconnect();
    } catch {
      /* ignore already-disconnected node */
    }
    try {
      muteNode?.disconnect();
    } catch {
      /* ignore already-disconnected node */
    }
    captureNode = null;
    muteNode = null;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    void audio?.close().catch(() => {});
    audio = null;
  };

  /** Watch the input level so silence auto-stops hands-free takes and the live meter reacts smoothly. */
  const watchSilence = (media: MediaStream, context: AudioContext) => {
    const source = context.createMediaStreamSource(media);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let quietSince = 0;
    let lastTick = performance.now();
    let fast = 0;
    let slow = 0;
    let floor = 0;
    const tick = () => {
      if (!recordingActive) return;
      analyser.getFloatTimeDomainData(samples);
      let peak = 0;
      let power = 0;
      for (const value of samples) {
        peak = Math.max(peak, Math.abs(value));
        power += value * value;
      }
      const now = performance.now();
      const step = Math.min(now - lastTick, 200);
      lastTick = now;
      const rms = Math.sqrt(power / samples.length);
      fast += (rms - fast) * (1 - Math.exp(-step / 50));
      slow += (rms - slow) * (1 - Math.exp(-step / 250));
      floor = Math.max(0.001, floor ? Math.min(fast, floor * (1 + step / 20000)) : fast);
      const speaking = slow > Math.max(QUIET_RMS, floor * 3);
      if (speaking) {
        voicedMs += step;
        lastSpokenSample = pcmSamples;
        lastSpokenAt = now;
      }
      levelHandler(Math.min(1, Math.pow(rms * 5.2, 0.72) * 0.75 + peak * 0.35));
      const elapsed = (now - startedAt) / 1000;
      if (held) {
        quietSince = 0;
      } else if (!speaking) {
        if (!quietSince) quietSince = now;
        // Nothing said yet: a pause to think is not the end of the take.
        else if (elapsed > MIN_SECONDS && now - quietSince > (voicedMs < MIN_VOICED_MS ? WAIT_FOR_SPEECH_MS : SILENCE_MS)) {
          reason = "silence";
          stopRecording();
          return;
        }
      } else {
        quietSince = 0;
      }
      if (elapsed > MAX_SECONDS) {
        reason = "limit";
        stopRecording();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  /** Words for everything recorded so far, refreshed reactively while the user speaks. */
  const livePass = async () => {
    if (!recordingActive || externalTake) return;
    if (liveBusy || pcmSamples === 0) return;
    const elapsedSeconds = (performance.now() - startedAt) / 1000;
    if (elapsedSeconds < LIVE_MIN_SECONDS || voicedMs < LIVE_MIN_VOICED_MS) return;

    // Roll long takes forward at a natural pause so each live pass stays short and snappy.
    const pauseMs = lastSpokenAt ? performance.now() - lastSpokenAt : 0;
    if (liveText && pcmSamples - committedSample > COMMIT_AFTER_SAMPLES && pauseMs >= COMMIT_PAUSE_MS) {
      committedPrefix = liveText;
      committedSample = Math.max(0, pcmSamples - COMMIT_OVERLAP_SAMPLES);
      lastPrefixLen = 0;
      lastPassSample = committedSample;
    }

    // Skip inference during silence when we already processed the latest voiced audio.
    if (pcmSamples - lastPassSample < 2400 || lastSpokenSample <= lastPassSample - 2400) return;

    const thisTake = take;
    const thisGen = liveGen;
    const snapshotSamples = pcmSamples;
    const tailSamples = flattenPcm(pcmChunks, snapshotSamples, committedSample);
    if (!tailSamples.length) return;

    liveBusy = true;
    const usedPrefixLen = committedSample === 0 ? lastPrefixLen : 0;
    try {
      const tailWords = await wordsFor(tailSamples, false, false, {
        take: thisTake,
        prefixSamples: usedPrefixLen
      });
      if (!recordingActive || thisTake !== take || thisGen !== liveGen) return;
      lastPassSample = snapshotSamples;
      lastPrefixLen = tailSamples.length;
      if (tailWords) {
        const { cleanFillers, customVocab } = getDictationSettings();
        const combined = mergeCommitted(committedPrefix, tailWords);
        const cleaned = cleanDictationText(combined, { cleanFillers, customVocab });
        if (cleaned && cleaned !== liveText) {
          liveText = cleaned;
          onText?.(cleaned, false);
        }
      }
    } catch {
      /* a live pass is a preview; the final pass reports any trouble */
    } finally {
      liveBusy = false;
    }
  };

  const scheduleLivePass = (delayOverride?: number) => {
    window.clearTimeout(liveTimer);
    if (!recordingActive || externalTake) return;
    const delay = delayOverride ?? localWhisperCadenceMs();
    liveTimer = window.setTimeout(async () => {
      liveTimer = 0;
      await livePass();
      if (recordingActive && !externalTake) {
        // If fresh speech already arrived while the pass ran, start the next pass right away.
        const hasFreshSpeech = pcmSamples - lastPassSample >= 2400 && lastSpokenSample > lastPassSample - 2400;
        scheduleLivePass(hasFreshSpeech ? 25 : undefined);
      }
    }, delay);
  };

  const transcribe = async (
    tailSamples: Float32Array,
    allSamples: Float32Array,
    prefix: string,
    prefixSamples: number,
    external: boolean,
    thisTake: number
  ) => {
    const deliver = onText;
    const shown = liveText;
    setState("busy");
    try {
      const heardTail = await wordsFor(
        tailSamples,
        true,
        external,
        { take: thisTake, prefixSamples, fallbackSamples: allSamples }
      );
      if (thisTake !== take) return;
      const rawCombined = prefix && heardTail ? mergeCommitted(prefix, heardTail) : heardTail;
      const { cleanFillers, customVocab } = getDictationSettings();
      const text = rawCombined
        ? cleanDictationText(rawCombined, { cleanFillers, customVocab })
        : "";
      if (text) deliver?.(text, true);
      else if (shown) deliver?.(cleanDictationText(shown, { cleanFillers, customVocab }) || shown, true);
      else showToast("No words were heard - try again a little closer to the microphone", true);
    } catch (error) {
      if (thisTake !== take) return;
      if (shown) deliver?.(shown, true);
      const message = error instanceof Error ? error.message : String(error);
      showToast(message, true);
    } finally {
      if (thisTake === take) {
        setState(false);
        if (onText === deliver) onText = null;
      }
    }
  };

  const stopRecording = () => {
    if (!recordingActive) return;
    if (captureNode && "port" in captureNode) {
      try {
        (captureNode as AudioWorkletNode).port.postMessage("flush");
      } catch {
        /* ignore if port closed */
      }
    }
    const thisTake = take;
    const wasCancelled = reason === "cancel";
    const total = pcmSamples;
    const tail = flattenPcm(pcmChunks, total, committedSample);
    const all = flattenPcm(pcmChunks, total, 0);
    const savedPrefix = committedPrefix;
    const savedPrefixLen = committedSample === 0 ? lastPrefixLen : 0;
    const savedVoicedMs = voicedMs;
    const savedLiveText = liveText;
    const savedLastPassSample = lastPassSample;
    const savedLastSpokenSample = lastSpokenSample;
    const isExternal = externalTake;
    const activeCloud = cloudSession;
    cloudSession = null;

    // Stop live passes cleanly while keeping `thisTake` intact so Parakeet reuses its Mel cache on final.
    liveGen += 1;
    releaseCapture();
    levelHandler(0);
    if (!wasCancelled) playDictationChime("stop");

    if (activeCloud) {
      if (wasCancelled) {
        activeCloud.cancel();
        take += 1;
        if (savedLiveText) onText?.(savedLiveText, true);
        setState(false);
        onText = null;
        return;
      }
      const deliver = onText;
      let settled = false;
      const busyTimer = window.setTimeout(() => {
        if (!settled && thisTake === take) setState("busy");
      }, 65);
      void activeCloud.finish().then(async (cloudFinal) => {
        settled = true;
        window.clearTimeout(busyTimer);
        if (thisTake !== take) return;
        const raw = (cloudFinal || savedLiveText).trim();
        if (raw) {
          const { cleanFillers, customVocab, smartPolish } = getDictationSettings();
          let finalClean = cleanDictationText(raw, { cleanFillers, customVocab }) || raw;
          if (isExternal && smartPolish) {
            setState("busy");
            const polished = await polishCloudSpeech({ text: finalClean, customVocab });
            if (thisTake !== take) return;
            finalClean = polished.text;
          }
          deliver?.(finalClean, true);
          setState(false);
          if (onText === deliver) onText = null;
          return;
        }
        // Cloud heard nothing despite speech: fall back to local model only if already cached.
        if (savedVoicedMs >= MIN_VOICED_MS && all.length > 0 && hasLocalWhisperCache()) {
          void transcribe(tail, all, savedPrefix, savedPrefixLen, isExternal, thisTake);
          return;
        }
        setState(false);
        if (onText === deliver) onText = null;
        if (all.length > 0) {
          showToast("No words were heard - try again a little closer to the microphone", true);
        }
      });
      return;
    }

    const silent = savedVoicedMs < MIN_VOICED_MS && !savedLiveText;
    if (silent && !wasCancelled && all.length > 0) {
      take += 1;
      setState(false);
      onText = null;
      showToast("No words were heard - try again a little closer to the microphone", true);
      return;
    }
    if (wasCancelled || all.length === 0) {
      take += 1;
      if (savedLiveText) onText?.(savedLiveText, true);
      setState(false);
      onText = null;
      return;
    }
    // Instant single-frame finalize when live words already cover all spoken audio.
    const liveCaughtUp =
      !isExternal &&
      Boolean(savedLiveText) &&
      savedLastPassSample > 0 &&
      savedLastSpokenSample <= savedLastPassSample + 2400;
    if (liveCaughtUp) {
      take += 1;
      const { cleanFillers, customVocab } = getDictationSettings();
      const settled = cleanDictationText(savedLiveText, { cleanFillers, customVocab }) || savedLiveText;
      onText?.(settled, true);
      setState(false);
      onText = null;
      return;
    }
    void transcribe(tail, all, savedPrefix, savedPrefixLen, isExternal, thisTake);
  };

  // ---- Windows' recognizer

  const releaseWinLevelMonitor = () => {
    winHasRealLevel = false;
    winMicStream?.getTracks().forEach((track) => track.stop());
    winMicStream = null;
    void winMicAudio?.close().catch(() => {});
    winMicAudio = null;
  };

  const attachWinLevelMonitor = async () => {
    try {
      const media = await openMicrophone();
      if (!winActive) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      winMicStream = media;
      const context = new AudioContext();
      winMicAudio = context;
      const source = context.createMediaStreamSource(media);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      winHasRealLevel = true;
      const tick = () => {
        if (!winActive || !winMicAudio) return;
        analyser.getFloatTimeDomainData(samples);
        let peak = 0;
        let power = 0;
        for (const value of samples) {
          peak = Math.max(peak, Math.abs(value));
          power += value * value;
        }
        const rms = Math.sqrt(power / samples.length);
        levelHandler(Math.min(1, Math.pow(rms * 5.2, 0.72) * 0.75 + peak * 0.35));
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch {
      /* keep synthetic pulse if mic stream cannot share during Windows speech */
    }
  };

  const winFinish = () => {
    winActive = false;
    window.clearInterval(winTimer);
    window.clearTimeout(winSafety);
    winTimer = 0;
    winSafety = 0;
    releaseWinLevelMonitor();
    levelHandler(0);
  };

  const formatWords = (raw: string) => {
    const { cleanFillers, customVocab } = getDictationSettings();
    return cleanDictationText(raw, { cleanFillers, customVocab });
  };

  const winSettle = (words: string) => {
    const cleaned = formatWords(words);
    if (cleaned) onText?.(cleaned, true);
    else showToast("No words were heard - try again a little closer to the microphone", true);
    winFinish();
    setState(false);
    onText = null;
  };

  const listenToWindows = (): Promise<void> => {
    if (winListenReady) return winListenReady;
    // speech.rs only sends the take under way, so no take check is needed here.
    winListenReady = listen<{ take: number; text: string; done: boolean }>("speech://words", ({ payload }) => {
      if (!winActive) return;
      const text = payload.text.trim();
      if (!payload.done) {
        const cleaned = formatWords(text);
        if (cleaned && cleaned !== liveText) {
          liveText = cleaned;
          winHeardAt = performance.now();
          onText?.(cleaned, false);
        }
        return;
      }
      winSettle(text || liveText);
    }).then(() => {});
    return winListenReady;
  };

  /** End the take: snap immediately if speech already settled, otherwise finish the phrase. */
  const winStop = () => {
    if (!winActive) return;
    window.clearInterval(winTimer);
    winTimer = 0;
    releaseWinLevelMonitor();
    playDictationChime("stop");
    if (liveText && performance.now() - winHeardAt >= 450) {
      void api.speechCancel().catch(() => {});
      winSettle(liveText);
      return;
    }
    setState("busy");
    void api.speechStop().catch(() => {});
    // The settled words normally arrive within half a second; never hang.
    winSafety = window.setTimeout(() => {
      if (winActive) winSettle(liveText);
    }, 4000);
  };

  const winCancel = () => {
    void api.speechCancel().catch(() => {});
    // Words already shown stay in the box as they are.
    if (liveText) onText?.(liveText, true);
    winFinish();
    setState(false);
    onText = null;
  };

  /** Hands-free takes end on a quiet spell, as the recording does. */
  const watchWindows = () => {
    winHeardAt = performance.now();
    let pulse = 0;
    winTimer = window.setInterval(() => {
      if (!winActive) return;
      const now = performance.now();
      const elapsed = (now - startedAt) / 1000;
      pulse += 1;
      if (!winHasRealLevel) {
        levelHandler(now - winHeardAt < 600 ? 0.35 + 0.25 * Math.abs(Math.sin(pulse / 2)) : 0.1);
      }
      if (elapsed > MAX_SECONDS) {
        winStop();
        return;
      }
      if (held) return;
      const quiet = now - winHeardAt;
      if ((liveText && quiet > SILENCE_MS) || (!liveText && elapsed > 8)) winStop();
    }, 150);
  };

  /** Try Windows' recognizer; false when it is not allowed, so the take records instead. */
  const startWindows = async (): Promise<boolean> => {
    await listenToWindows();
    try {
      await api.speechStart();
    } catch (error) {
      if (String(error) === "privacy") {
        winPrivacyDenied = true;
        if (!privacyTold) {
          privacyTold = true;
          showToast("For words that appear as you speak, turn on Online speech recognition in Windows Settings > Privacy & security > Speech");
        }
      }
      return false;
    }
    winActive = true;
    startedAt = performance.now();
    if (stopWhenOpen) {
      if (reason === "cancel") winCancel();
      else winStop();
      return true;
    }
    setState("recording");
    playDictationChime("start");
    watchWindows();
    void attachWinLevelMonitor();
    return true;
  };

  return {
    get recording() {
      return recordingActive || opening || winActive;
    },
    onState(handler) {
      stateHandler = handler;
    },
    onLevel(handler) {
      levelHandler = handler;
    },
    onWords(handler) {
      wordsHandler = handler;
    },
    letGo() {
      held = false;
    },
    start(text, options) {
      if (recordingActive || opening || winActive) return;
      onText = (words, final) => {
        wordsHandler(words, final);
        text(words, final);
      };
      held = options?.hold === true;
      externalTake = options?.external === true;
      pcmChunks = [];
      pcmSamples = 0;
      reason = "user";
      voicedMs = 0;
      lastSpokenSample = 0;
      lastSpokenAt = 0;
      lastPassSample = 0;
      committedPrefix = "";
      committedSample = 0;
      lastPrefixLen = 0;
      take += 1;
      liveGen += 1;
      liveText = "";
      if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
        showToast("This window cannot record sound", true);
        return;
      }
      setState("connecting");
      opening = true;
      stopWhenOpen = false;
      // Always use automatic multi-tier Cloud Mic (Gemini -> Meta Muse -> AssemblyAI -> Groq -> Cloudflare)
      // with automatic offline fallback to Windows Live / cached local speech.
      record(true);
      return;
    },
    stop() {
      if (winActive) winStop();
      else if (recordingActive) stopRecording();
      else if (opening) stopWhenOpen = true;
    },
    cancel() {
      if (opening) {
        reason = "cancel";
        stopWhenOpen = true;
        return;
      }
      if (winActive) {
        winCancel();
        return;
      }
      if (!recordingActive) return;
      reason = "cancel";
      stopRecording();
    }
  };

  /** 16 kHz mono PCM capture: enters Listening immediately on mic open (~50ms)
   *  while Cloud Nova-3 connects in parallel and burst-flushes early audio. */
  function record(preferCloud = false) {
    const thisTake = take;
    const settings = getDictationSettings();
    let localFallbackStarted = false;

    const activateBuiltInFallback = () => {
      if (localFallbackStarted || thisTake !== take) return;
      localFallbackStarted = true;
      cloudSession = null;

      // Final fallback on Windows: hand off directly to HormaOS built-in mic (Windows speech)
      // without triggering any local model download.
      const canUseBuiltIn = !externalTake && IS_WINDOWS && !winPrivacyDenied;
      if (canUseBuiltIn) {
        if (recordingActive) {
          recordingActive = false;
          liveGen += 1;
          releaseCapture();
          void startWindows().then((heard) => {
            if (heard || thisTake !== take) return;
            if (hasLocalWhisperCache()) record(false);
            else {
              setState(false);
              onText = null;
            }
          });
        }
        return;
      }

      void warmLocalWhisper();
      if (recordingActive && !externalTake) {
        scheduleLivePass(25);
      }
    };

    if (preferCloud) {
      cloudSession = startCloudSpeech({
        language: "auto",
        customVocab: settings.customVocab,
        onWords: (raw) => {
          if (!recordingActive || thisTake !== take) return;
          const { cleanFillers, customVocab } = getDictationSettings();
          const cleaned = cleanDictationText(raw, { cleanFillers, customVocab }) || raw;
          if (cleaned && cleaned !== liveText) {
            liveText = cleaned;
            onText?.(cleaned, false);
          }
        },
        onFallback: () => {
          activateBuiltInFallback();
        }
      });
    } else {
      // The local model's first download or warm-up runs while the user begins speaking.
      void warmLocalWhisper();
    }

    openMicrophone()
      .then(async (media) => {
        if (thisTake !== take || stopWhenOpen) {
          cloudSession?.cancel();
          cloudSession = null;
          media.getTracks().forEach((track) => track.stop());
          opening = false;
          if (thisTake === take) {
            setState(false);
            onText = null;
          }
          return;
        }

        // If all cloud tiers failed or ran out while opening, switch immediately to
        // HormaOS built-in mic (Windows speech) as the final fallback.
        if (preferCloud && localFallbackStarted) {
          const canUseBuiltIn = !externalTake && IS_WINDOWS && !winPrivacyDenied;
          if (canUseBuiltIn) {
            media.getTracks().forEach((track) => track.stop());
            const heard = await startWindows();
            if (heard) {
              opening = false;
              return;
            }
            if (stopWhenOpen || thisTake !== take) {
              opening = false;
              setState(false);
              onText = null;
              return;
            }
            if (hasLocalWhisperCache()) {
              record(false);
            } else {
              opening = false;
              setState(false);
              onText = null;
            }
            return;
          }
        }

        stream = media;
        const context = new AudioContext();
        audio = context;
        if (context.state === "suspended") {
          await context.resume().catch(() => {});
        }
        const source = context.createMediaStreamSource(media);
        const silentOut = context.createGain();
        silentOut.gain.value = 0;
        muteNode = silentOut;

        const pushPcm = (chunk: Float32Array) => {
          if (!recordingActive || chunk.length === 0) return;
          pcmChunks.push(chunk);
          pcmSamples += chunk.length;
          cloudSession?.sendPcm(chunk);
        };

        let attached = false;
        if (!workletBlocked && context.audioWorklet) {
          try {
            await context.audioWorklet.addModule(workletBlobUrl());
            const node = new AudioWorkletNode(context, PCM_WORKLET_NAME, {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              channelCount: 1
            });
            node.port.onmessage = (event: MessageEvent<Float32Array>) => {
              if (event.data instanceof Float32Array) pushPcm(event.data);
            };
            source.connect(node);
            node.connect(silentOut);
            silentOut.connect(context.destination);
            captureNode = node;
            attached = true;
          } catch {
            workletBlocked = true;
          }
        }

        if (!attached) {
          const processor = context.createScriptProcessor(4096, 1, 1);
          const resampleState = { phase: 0, prev: 0, hasPrev: false };
          processor.onaudioprocess = (event: AudioProcessingEvent) => {
            if (!recordingActive) return;
            const channel = event.inputBuffer.getChannelData(0);
            if (channel.length > 0) {
              pushPcm(downsampleMono(channel, context.sampleRate, resampleState));
            }
          };
          source.connect(processor);
          processor.connect(silentOut);
          silentOut.connect(context.destination);
          captureNode = processor;
        }

        recordingActive = true;
        startedAt = performance.now();
        lastSpokenAt = startedAt;
        opening = false;
        // Let go (or cancelled) while the microphone was still opening.
        if (stopWhenOpen) {
          cloudSession?.cancel();
          cloudSession = null;
          releaseCapture();
          setState(false);
          onText = null;
          return;
        }
        setState("recording");
        playDictationChime("start");
        if (!cloudSession) {
          scheduleLivePass();
        }
        watchSilence(media, context);
      })
      .catch((error: DOMException) => {
        cloudSession?.cancel();
        cloudSession = null;
        opening = false;
        setState(false);
        releaseCapture();
        const refused = error?.name === "NotAllowedError" || error?.name === "SecurityError";
        showToast(
          refused
            ? "Allow the microphone for HORMACHUELOS in Windows Settings > Privacy & security > Microphone"
            : "No microphone was found",
          true
        );
      });
  }
}

const MIC_KEY = "hormachuelos.dictation.mic";

/** The microphone picked from the button's right-click menu; "" is the system default. */
export function chosenMicrophone(): string {
  try {
    return localStorage.getItem(MIC_KEY) ?? "";
  } catch {
    return "";
  }
}

export function chooseMicrophone(deviceId: string) {
  try {
    if (deviceId) localStorage.setItem(MIC_KEY, deviceId);
    else localStorage.removeItem(MIC_KEY);
  } catch {
    /* the choice lasts this session only */
  }
}

/** Every microphone Windows offers. Names are blank until the app has used one once. */
export async function listMicrophones(): Promise<{ id: string; label: string }[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter(
      (device) =>
        device.kind === "audioinput" && device.deviceId && device.deviceId !== "default" && device.deviceId !== "communications"
    )
    .map((device, index) => ({ id: device.deviceId, label: device.label || `Microphone ${index + 1}` }));
}

/** The chosen microphone, or the default one when the chosen one is gone (unplugged). */
async function openMicrophone(): Promise<MediaStream> {
  const base: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1
  };
  const chosen = chosenMicrophone();
  if (chosen) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: chosen } } });
    } catch (error) {
      const name = (error as DOMException)?.name;
      if (name !== "OverconstrainedError" && name !== "NotFoundError") throw error;
      chooseMicrophone("");
      showToast("The chosen microphone is not connected - using the default one");
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: base });
}

interface WordsMeta {
  take: number;
  prefixSamples: number;
  fallbackSamples?: Float32Array;
}

/**
 * Returns spoken text from raw 16 kHz mono PCM samples (raw on `final: false` so rolling
 * prefix commits can deduplicate cleanly before running `cleanDictationText`).
 */
async function wordsFor(
  samples: Float32Array,
  final: boolean,
  external: boolean,
  meta: WordsMeta
): Promise<string> {
  const { language } = getDictationSettings();
  const local = await hearLocally(samples, final && !external, {
    take: meta.take,
    prefixSamples: meta.prefixSamples,
    final
  });
  if (local === "later" && !final) return "";
  if (local !== null && local !== "later") return local;
  const cloudSamples = final && meta.fallbackSamples ? meta.fallbackSamples : samples;
  return api.transcribeAudio(await blobToBase64(wavOf(cloudSamples)), "audio/wav", language);
}

function wavOf(samples: Float32Array): Blob {
  const bytes = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) bytes.setUint8(offset + index, value.charCodeAt(index));
  };
  text(0, "RIFF");
  bytes.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true); // PCM
  bytes.setUint16(22, 1, true); // mono
  bytes.setUint32(24, WAV_RATE, true);
  bytes.setUint32(28, WAV_RATE * 2, true);
  bytes.setUint16(32, 2, true);
  bytes.setUint16(34, 16, true);
  text(36, "data");
  bytes.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const level = Math.max(-1, Math.min(1, samples[index]));
    bytes.setInt16(44 + index * 2, level < 0 ? level * 0x8000 : level * 0x7fff, true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read the recording"));
    reader.readAsDataURL(blob);
  });
}
