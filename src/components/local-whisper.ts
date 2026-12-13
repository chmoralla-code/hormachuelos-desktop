// The microphone's built-in AI speech engine (whisper-worker.ts): multilingual
// Whisper running locally on your GPU (WebGPU) or processor (WASM). Nothing
// leaves the PC unless the local model cannot run, in which case the server's
// `media` function catches it.
//
// Each model downloads once when first picked (~100 MB for Balanced, ~250 MB
// for Accurate, ~550 MB for Pro Turbo) and stays cached in the WebView.
// Parakeet (parakeet-worker.ts) answers the same messages; it knows no
// Tagalog or Asian languages, so with one of those picked Balanced hears.

import { getDictationSettings, LOCAL_USED_KEY, whisperModelSpec, type WhisperModelTier } from "./dictation-settings";
import { showToast } from "./toast";

export type LocalWhisperDevice = "webgpu" | "wasm" | null;

export interface LocalWhisperState {
  downloading: boolean;
  ready: boolean;
  failed: boolean;
  model: WhisperModelTier;
  device: LocalWhisperDevice;
  threads: number;
}

/** The first download can be slow; past this the take goes to the server instead. */
const LOAD_WAIT_MS = 240_000;
/** A minute of speech on a slower processor; past this the server hears it. */
const HEAR_WAIT_MS = 90_000;
/** Loading from the WebView's cache is quick: only a real download shows its progress. */
const QUIET_LOAD_MS = 1500;

let worker: Worker | null = null;
let loading: Promise<boolean> | null = null;
let loadingModel: WhisperModelTier | null = null;
let readyModel: WhisperModelTier | null = null;
let activeDevice: LocalWhisperDevice = null;
let activeThreads = 1;
let failedModel: WhisperModelTier | null = null;
let loadStarted = 0;
let lastShown = -1;
let downloading = false;

const downloadWatchers = new Set<(downloading: boolean) => void>();
const stateWatchers = new Set<(state: LocalWhisperState) => void>();
let next = 0;

/** The model that really hears, which differs from the one picked only for Parakeet. */
function hearingModel(): WhisperModelTier {
  const { model, language } = getDictationSettings();
  // Parakeet v2 hears English only: Whisper Balanced takes every other language.
  return model === "parakeet" && language !== "en" ? "base" : model;
}

function currentState(): LocalWhisperState {
  const model = hearingModel();
  return {
    downloading,
    ready: readyModel === model,
    failed: failedModel === model,
    model,
    device: readyModel === model ? activeDevice : null,
    threads: readyModel === model ? activeThreads : 0
  };
}

/** True when this computer has already cached a local speech model before. */
export function hasLocalWhisperCache(): boolean {
  try {
    return localStorage.getItem(LOCAL_USED_KEY) === "1";
  } catch {
    return false;
  }
}

export function isLocalWhisperReady(): boolean {
  return readyModel === hearingModel();
}

export function isLocalWhisperFailed(): boolean {
  return failedModel === hearingModel();
}

function notifyState() {
  const snapshot = currentState();
  stateWatchers.forEach((watch) => watch(snapshot));
}

const setDownloading = (on: boolean) => {
  if (on !== downloading) {
    downloading = on;
    downloadWatchers.forEach((watch) => watch(on));
  }
  notifyState();
};

/** Told when a first-time model download starts and ends. */
export function onLocalWhisperDownload(watch: (downloading: boolean) => void): () => void {
  downloadWatchers.add(watch);
  return () => downloadWatchers.delete(watch);
}

/** Told whenever download, ready, model, or GPU/CPU state changes. */
export function onLocalWhisperState(watch: (state: LocalWhisperState) => void): () => void {
  stateWatchers.add(watch);
  return () => stateWatchers.delete(watch);
}

/** Current local speech model status for Settings and the microphone menu. */
export function localWhisperInfo(): LocalWhisperState {
  return currentState();
}

const waiting = new Map<
  number,
  {
    settle: (answer: { text?: string; language?: string; error?: string; device?: LocalWhisperDevice; threads?: number; skipped?: boolean }) => void;
    live: boolean;
  }
>();
export interface LocalHearMeta {
  take?: number;
  prefixSamples?: number;
  final?: boolean;
}

export function localWhisperCadenceMs(): number {
  const model = hearingModel();
  if (readyModel !== model) return 650;
  if (activeDevice === "webgpu" || (model === "parakeet" && activeThreads > 1)) return 120;
  if (model === "parakeet" || activeThreads > 1) return 200;
  return 280;
}

let workerKind: "whisper" | "parakeet" | null = null;

function spawn(model: WhisperModelTier): Worker {
  const kind = model === "parakeet" ? "parakeet" : "whisper";
  if (worker && workerKind === kind) return worker;
  if (worker) {
    // Switching engines: the old one's model leaves memory with it.
    for (const entry of waiting.values()) entry.settle({ error: "the speech model changed" });
    waiting.clear();
    worker.terminate();
    readyModel = null;
  }
  workerKind = kind;
  worker =
    kind === "parakeet"
      ? new Worker(new URL("./parakeet-worker.ts", import.meta.url), { type: "module" })
      : new Worker(new URL("./whisper-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data?.ready && data?.model) {
      readyModel = data.model as WhisperModelTier;
      activeDevice = (data.device as LocalWhisperDevice) ?? null;
      if (typeof data.threads === "number") activeThreads = data.threads;
      notifyState();
      return;
    }
    if (typeof data?.progress === "number") {
      const step = Math.floor(data.progress / 10) * 10;
      const spec = whisperModelSpec(loadingModel ?? hearingModel());
      if (readyModel !== spec.id && step > lastShown && performance.now() - loadStarted > QUIET_LOAD_MS) {
        lastShown = step;
        setDownloading(true);
        showToast(`Getting ${spec.label} speech model (one time, ${spec.sizeNote}): ${step}%`);
      }
      return;
    }
    waiting.get(data?.id)?.settle(data);
    waiting.delete(data?.id);
  };
  worker.onerror = (event) => {
    // The worker itself would not start: everything it owed fails at once.
    for (const entry of waiting.values()) entry.settle({ error: event.message || "the speech worker stopped" });
    waiting.clear();
    worker?.terminate();
    worker = null;
    readyModel = null;
    activeDevice = null;
    loading = null;
    loadingModel = null;
    setDownloading(false);
  };
  return worker;
}

function ask(
  samples: Float32Array | undefined,
  model: WhisperModelTier,
  language: string,
  limit: number,
  meta?: LocalHearMeta
): Promise<string> {
  const isLive = Boolean(samples && meta?.final === false);
  // Supersede any queued/stale live preview so the latest audio wins cleanly.
  if (samples) {
    for (const [pendingId, entry] of waiting.entries()) {
      if (entry.live) {
        waiting.delete(pendingId);
        entry.settle({ skipped: true });
      }
    }
  }
  const id = (next += 1);
  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      waiting.delete(id);
      reject(new Error("the free speech model took too long"));
    }, limit);
    // Spawn first: starting a different engine fails what the old one still owed.
    const speaker = spawn(model);
    waiting.set(id, {
      live: isLive,
      settle: (answer) => {
        window.clearTimeout(timer);
        if (answer.skipped) {
          resolve("");
          return;
        }
        if (answer.device) {
          activeDevice = answer.device;
        }
        if (typeof answer.threads === "number") {
          activeThreads = answer.threads;
        }
        if (answer.error !== undefined) reject(new Error(answer.error));
        else resolve(answer.text ?? "");
      }
    });
    if (samples) {
      const transferable = new Float32Array(samples);
      speaker.postMessage(
        {
          id,
          samples: transferable,
          model,
          language,
          take: meta?.take,
          prefixSamples: meta?.prefixSamples,
          final: meta?.final
        },
        [transferable.buffer]
      );
    } else {
      speaker.postMessage({ id, model, language });
    }
  });
}

/** Start fetching the selected local model as a take begins. */
export function warmLocalWhisper(): Promise<boolean> {
  const { language } = getDictationSettings();
  const model = hearingModel();
  if (readyModel === model) return Promise.resolve(true);
  if (!loading || loadingModel !== model) {
    failedModel = null;
    loadingModel = model;
    loadStarted = performance.now();
    lastShown = -1;
    loading = ask(undefined, model, language, LOAD_WAIT_MS)
      .then(
        () => {
          readyModel = model;
          notifyState();
          return true;
        },
        (error) => {
          console.warn("local speech model unavailable", error);
          failedModel = model;
          if (loadingModel === model) loading = null;
          notifyState();
          return false;
        }
      )
      .finally(() => {
        if (loadingModel === model) setDownloading(false);
      });
  }
  return loading;
}

/**
 * Load the model a little after the window opens, when this computer has used
 * it before: from the cache it still takes ~4 s, which the first take would
 * otherwise spend with no words showing. Never a first download.
 */
let warmedEarly = false;
export function warmIfUsedBefore() {
  if (warmedEarly) return;
  warmedEarly = true;
  if (!hasLocalWhisperCache()) return;
  window.setTimeout(() => void warmLocalWhisper(), 1200);
}

/**
 * The words in `samples` (16 kHz mono), heard on this computer. "later" while
 * the model is still arriving and the caller should not wait (a live preview);
 * null when it cannot run here, so the caller asks the server.
 */
export async function hearLocally(
  samples: Float32Array,
  wait: boolean,
  meta?: LocalHearMeta
): Promise<string | "later" | null> {
  const { language } = getDictationSettings();
  const model = hearingModel();
  if (failedModel === model) return null;
  if (readyModel !== model) {
    if (!wait) return "later";
    if (!(await warmLocalWhisper())) return null;
  }
  try {
    const text = await ask(samples, model, language, HEAR_WAIT_MS, meta);
    try {
      localStorage.setItem(LOCAL_USED_KEY, "1");
    } catch {
      /* only the head start is lost */
    }
    return text;
  } catch (error) {
    console.warn("local speech model could not hear the take", error);
    return null;
  }
}
