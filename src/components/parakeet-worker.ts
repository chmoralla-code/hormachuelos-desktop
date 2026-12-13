// NVIDIA Parakeet TDT 0.6B v2 in a Web Worker (parakeet.js), picked in
// local-whisper.ts for the "parakeet" model when the language is English: the
// English-only Parakeet the Hex dictation app offers (anoma.ly/hex), quick, with
// its own punctuation and capitals. It speaks the same
// messages as whisper-worker.ts:
//
// In:  { id, samples?: Float32Array }
// Out: { id, text } or { id, error }, { progress: 0..100 }, and { ready: true, model, device }
//
// It runs on the processor from the int8 files (~660 MB, downloaded once). The
// GPU copy is a single 1.2 GB file the runtime cannot load (std::bad_alloc on
// an Intel Iris Xe, 11 Dec 2026), and trying it costs that whole download.

import { fromHub } from "parakeet.js";

type Parakeet = Awaited<ReturnType<typeof fromHub>>;

const MODEL_KEY = "parakeet-tdt-0.6b-v2";

let loading: Promise<Parakeet> | null = null;
const device = "wasm";
const cpuThreads =
  typeof SharedArrayBuffer !== "undefined"
    ? Math.min(8, Math.max(2, Math.floor((self.navigator?.hardwareConcurrency || 4) * 0.75)))
    : 1;

function load(): Promise<Parakeet> {
  if (loading) return loading;
  // The encoder is nearly the whole download, so its file is the progress shown.
  const progress = ({ loaded, total, file }: { loaded: number; total: number; file: string }) => {
    if (/encoder/.test(file) && total > 0) self.postMessage({ progress: Math.round((loaded / total) * 100) });
  };
  loading = (async () => {
    const model = await fromHub(MODEL_KEY, {
      backend: "wasm",
      encoderQuant: "int8",
      decoderQuant: "int8",
      preprocessorBackend: "js",
      cpuThreads,
      progress
    });
    self.postMessage({ ready: true, model: "parakeet", device, threads: cpuThreads });
    return model;
  })().catch((error) => {
    // A failed download (offline, say) is tried again on the next take.
    loading = null;
    throw error;
  });
  return loading;
}

/** `samples` with this much silence (16 kHz samples) before and after. */
function padded(samples: Float32Array, before: number, after: number): Float32Array {
  const out = new Float32Array(before + samples.length + after);
  out.set(samples, before);
  return out;
}

interface WorkerRequest {
  id: number;
  samples?: Float32Array;
  take?: number;
  prefixSamples?: number;
  final?: boolean;
}

// One inference runs at a time, while stale queued live previews are skipped immediately.
const pending: WorkerRequest[] = [];
let running = false;
let lastTake = -1;

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (req.samples) {
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      if (pending[index].samples && pending[index].final === false) {
        const [dropped] = pending.splice(index, 1);
        self.postMessage({ id: dropped.id, skipped: true });
      }
    }
  }
  pending.push(req);
  if (!running) void drain();
};

async function drain() {
  running = true;
  try {
    while (pending.length) {
      const nextReq = pending.shift()!;
      await answer(nextReq);
    }
  } finally {
    running = false;
  }
}

async function answer({ id, samples, take, prefixSamples = 0, final = true }: WorkerRequest) {
  try {
    const model = await load();
    if (!samples) {
      self.postMessage({ id, text: "", device, threads: cpuThreads });
      return;
    }
    if (take !== undefined && take !== lastTake) {
      model.resetMelCache?.();
      model.clearIncrementalCache?.();
      lastTake = take;
    }
    const PAD_BEFORE = 4000;
    // Brief trailing silence on short clips prevents clipped final consonants and short-clip hallucinations.
    const padAfter = samples.length < 2.5 * 16000 ? 2400 : 0;
    const opts = {
      enableProfiling: false,
      returnTimestamps: false,
      returnConfidences: false,
      prefixSamples: prefixSamples > 0 ? prefixSamples + PAD_BEFORE : 0
    };
    // A take that starts mid-sound can come back empty ("Dig it, uh, dig it"
    // cut at its first syllable did, every time); a little silence first fixes
    // it, and an empty final answer gets one more try with padding around it.
    let text = (await model.transcribe(padded(samples, PAD_BEFORE, padAfter), 16000, opts)).utterance_text ?? "";
    if (final && !text.trim()) {
      model.resetMelCache?.();
      text = (await model.transcribe(padded(samples, 8000, 8000), 16000, {
        enableProfiling: false,
        returnTimestamps: false,
        returnConfidences: false
      })).utterance_text ?? "";
    }
    self.postMessage({ id, text, device, threads: cpuThreads });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
}
