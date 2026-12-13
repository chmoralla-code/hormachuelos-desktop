// Local speech recognition in a Web Worker (local-whisper.ts): runs
// multilingual Whisper on WebGPU when available (with shader-f16 precision
// where supported) and falls back cleanly to WebAssembly CPU when needed.
// Supports 99+ languages including English and Tagalog/Taglish, and lets the
// user switch between Balanced (base), Accurate (small), and Pro Turbo
// (large-v3-turbo) without changing the window layout.
//
// In:  { id, samples?: Float32Array, model: "base" | "small" | "turbo", language: string }
// Out: { id, text, language } or { id, error }, { progress: 0..100 }, and { ready: true, model, device }

import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";

export type WorkerModelTier = "base" | "small" | "turbo";
export type WorkerDevice = "webgpu" | "wasm";

const WASM_THREADS =
  typeof SharedArrayBuffer !== "undefined"
    ? Math.min(8, Math.max(2, Math.floor((self.navigator?.hardwareConcurrency || 4) * 0.75)))
    : 1;

if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.numThreads = WASM_THREADS;
  env.backends.onnx.wasm.simd = true;
}

const MODEL_REPOS: Record<WorkerModelTier, string> = {
  base: "onnx-community/whisper-base",
  small: "onnx-community/whisper-small",
  turbo: "onnx-community/whisper-large-v3-turbo"
};

interface WorkerRequest {
  id: number;
  samples?: Float32Array;
  model?: WorkerModelTier;
  language?: string;
  final?: boolean;
}

let activeKey: WorkerModelTier | null = null;
let activeDevice: WorkerDevice = "wasm";
let modelPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;

async function detectWebGPU(): Promise<{ available: boolean; fp16: boolean }> {
  try {
    const nav = self.navigator as unknown as {
      gpu?: { requestAdapter(): Promise<{ features?: { has(name: string): boolean } } | null> };
    };
    const adapter = await nav?.gpu?.requestAdapter();
    if (!adapter) return { available: false, fp16: false };
    return { available: true, fp16: Boolean(adapter.features?.has("shader-f16")) };
  } catch {
    return { available: false, fp16: false };
  }
}

async function createPipeline(tier: WorkerModelTier): Promise<{ pipe: AutomaticSpeechRecognitionPipeline; device: WorkerDevice }> {
  const repo = MODEL_REPOS[tier] ?? MODEL_REPOS.base;
  const progress_callback = (info: { status: string; progress?: number }) => {
    if (info.status === "progress_total") {
      self.postMessage({ progress: Math.round(info.progress ?? 0) });
    }
  };

  const gpu = await detectWebGPU();
  if (gpu.available) {
    try {
      const pipe = (await pipeline("automatic-speech-recognition", repo, {
        device: "webgpu",
        dtype: {
          encoder_model: gpu.fp16 ? "fp16" : "fp32",
          decoder_model_merged: "q4"
        },
        progress_callback
      })) as AutomaticSpeechRecognitionPipeline;
      return { pipe, device: "webgpu" };
    } catch (error) {
      console.warn("WebGPU whisper load failed, falling back to WASM", error);
    }
  }

  const wasmDtype =
    tier === "turbo"
      ? ({ encoder_model: "q8", decoder_model_merged: "q4" } as const)
      : "q8";

  const pipe = (await pipeline("automatic-speech-recognition", repo, {
    device: "wasm",
    dtype: wasmDtype,
    progress_callback
  })) as AutomaticSpeechRecognitionPipeline;
  return { pipe, device: "wasm" };
}

async function load(tier: WorkerModelTier): Promise<AutomaticSpeechRecognitionPipeline> {
  if (modelPromise && activeKey === tier) return modelPromise;

  const previous = modelPromise;
  activeKey = tier;
  modelPromise = (async () => {
    if (previous) {
      try {
        const oldPipe = await previous;
        await oldPipe.dispose?.();
      } catch {
        /* ignore cleanup errors from an earlier load */
      }
    }
    const { pipe, device } = await createPipeline(tier);
    activeDevice = device;
    self.postMessage({ ready: true, model: tier, device, threads: device === "wasm" ? WASM_THREADS : 0 });
    return pipe;
  })().catch((error) => {
    // A failed download (offline, say) is tried again on the next take.
    if (activeKey === tier) {
      modelPromise = null;
      activeKey = null;
    }
    throw error;
  });

  return modelPromise;
}

// One inference runs at a time; queued stale live passes are dropped cleanly.
const pending: WorkerRequest[] = [];
let running = false;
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

async function answer({ id, samples, model = "base", language = "en" }: WorkerRequest) {
  try {
    const hear = await load(model);
    if (!samples) {
      self.postMessage({ id, text: "", device: activeDevice, threads: activeDevice === "wasm" ? WASM_THREADS : 0 });
      return;
    }

    const spokenLanguage = language && language !== "auto" ? language : undefined;

    // Clips under 29s fit a single Whisper window and skip chunk stitching overhead.
    const baseOpts: Record<string, unknown> = { task: "transcribe" };
    if (spokenLanguage) baseOpts.language = spokenLanguage;
    const options =
      samples.length > 29 * 16_000
        ? { ...baseOpts, chunk_length_s: 30, stride_length_s: 5 }
        : baseOpts;
    const heard = await hear(samples, options);
    const text = Array.isArray(heard) ? heard.map((part) => part.text).join(" ") : heard.text;
    self.postMessage({ id, text, language: spokenLanguage ?? "auto", device: activeDevice, threads: activeDevice === "wasm" ? WASM_THREADS : 0 });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
}
