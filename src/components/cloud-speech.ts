// Real-time cloud dictation client (Deepgram Nova-3 via Cloudflare Edge speech-worker).
//
// Starts streaming immediately without blocking microphone activation: early
// 16 kHz PCM chunks captured while the ~110 ms WebSocket handshake completes
// are queued locally and burst-flushed the millisecond the socket opens, so
// the user never waits on a spinner and never loses their first syllable.

import { currentSession } from "../cloud";
import { cleanDictationText, parseCustomVocab } from "./dictation-cleanup";
import { getDictationSettings, type DictationLanguage } from "./dictation-settings";

const SPEECH_WORKER_ORIGIN = "https://hormachuelos-speech.chmoralla.workers.dev";
const SPEECH_STREAM_WS = "wss://hormachuelos-speech.chmoralla.workers.dev";
const CONNECT_TIMEOUT_MS = 4_000;
const FINALIZE_WAIT_MS = 1_100;
const POLISH_TIMEOUT_MS = 1_650;
const MAX_EARLY_CHUNKS = 80;

let lastWarmAt = 0;

/** Silently warm the TCP/TLS connection to Cloudflare Edge on mic hover (~150 ms saved on click). */
export function warmCloudSpeech(): void {
  const now = performance.now();
  if (now - lastWarmAt < 25_000) return;
  lastWarmAt = now;
  void fetch(SPEECH_WORKER_ORIGIN, { method: "HEAD" }).catch(() => {});
}

export interface CloudSpeechSession {
  /** Queue or stream a 16 kHz mono Float32 PCM chunk as linear16 Int16. */
  sendPcm(samples: Float32Array): void;
  /** Flush any in-progress word and return the final combined transcript. */
  finish(): Promise<string>;
  /** Close immediately without waiting for trailing frames. */
  cancel(): void;
  /** Current combined transcript heard so far. */
  readonly text: string;
  /** True once WebSocket is open and hasn't failed. */
  readonly alive: boolean;
}

function floatToLinear16(samples: Float32Array): ArrayBuffer {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out.buffer;
}

function extractKeyterms(customVocab: string): string[] {
  const parsed = parseCustomVocab(customVocab);
  const terms: string[] = [];
  const push = (value: string) => {
    const clean = value.trim();
    if (clean && clean.length <= 40 && !terms.includes(clean) && terms.length < 15) {
      terms.push(clean);
    }
  };
  for (const term of parsed.terms) push(term);
  for (const rule of parsed.replacements) push(rule.to);
  return terms;
}

/**
 * Create a live Nova-3 cloud speech session immediately (non-blocking).
 * Audio chunks fed via `sendPcm` while connecting are buffered and burst-flushed
 * as soon as the Edge WebSocket opens. If auth/network/quota fails, `onFallback`
 * fires so `dictation.ts` seamlessly hands off to Local AI / Windows Live.
 */
export function startCloudSpeech(options: {
  language: DictationLanguage;
  customVocab: string;
  onWords: (text: string, isFinalChunk: boolean) => void;
  onFallback: () => void;
}): CloudSpeechSession {
  let ws: WebSocket | null = null;
  let socketOpen = false;
  let upstreamReady = false;
  let closed = false;
  let finishing = false;
  let failed = false;
  let settledParts: string[] = [];
  let interim = "";
  let lastEmitted = "";
  let finalizeResolver: ((text: string) => void) | null = null;
  let finalizeTimer = 0;
  let connectTimer = 0;
  const earlyQueue: ArrayBuffer[] = [];

  const combinedText = () => {
    if (!interim) return settledParts.join(" ").trim();
    return [...settledParts, interim].join(" ").trim();
  };

  const resolveFinish = () => {
    if (finalizeTimer) {
      window.clearTimeout(finalizeTimer);
      finalizeTimer = 0;
    }
    if (finalizeResolver) {
      const done = finalizeResolver;
      finalizeResolver = null;
      done(combinedText());
    }
  };

  const closeSocket = (sendCloseStream: boolean) => {
    if (closed) return;
    closed = true;
    if (connectTimer) {
      window.clearTimeout(connectTimer);
      connectTimer = 0;
    }
    earlyQueue.length = 0;
    try {
      if (sendCloseStream && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "CloseStream" }));
      }
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    } catch {
      /* ignore */
    }
    ws = null;
  };

  const triggerFallback = () => {
    if (failed) return;
    failed = true;
    resolveFinish();
    closeSocket(false);
    if (!finishing) options.onFallback();
  };

  const flushEarly = () => {
    if (!ws || ws.readyState !== WebSocket.OPEN || earlyQueue.length === 0) return;
    for (const buf of earlyQueue) {
      try {
        ws.send(buf);
      } catch {
        break;
      }
    }
    earlyQueue.length = 0;
  };

  // Start auth + Edge WebSocket handshake immediately in background.
  void (async () => {
    const session = await currentSession();
    if (closed || finishing) return;
    if (!session?.access_token) {
      triggerFallback();
      return;
    }

    const params = new URLSearchParams({ lang: options.language || "auto" });
    const keyterms = extractKeyterms(options.customVocab);
    if (keyterms.length > 0) params.set("keyterms", keyterms.join(","));

    const url = `${SPEECH_STREAM_WS}/?${params.toString()}`;
    try {
      ws = new WebSocket(url, ["horma-auth", session.access_token]);
    } catch {
      triggerFallback();
      return;
    }
    ws.binaryType = "arraybuffer";

    connectTimer = window.setTimeout(() => {
      if (!upstreamReady && !closed) triggerFallback();
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (closed) {
        ws?.close();
        return;
      }
      socketOpen = true;
      flushEarly();
      // If user already stopped while socket was still connecting, flush Finalize now.
      if (finishing && ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "Finalize" }));
        } catch {
          resolveFinish();
        }
      }
    };

    ws.onmessage = (event) => {
      if (closed || typeof event.data !== "string") return;
      let msg: { type?: string; text?: string; isFinal?: boolean; speechFinal?: boolean; message?: string };
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === "ready") {
        upstreamReady = true;
        if (connectTimer) {
          window.clearTimeout(connectTimer);
          connectTimer = 0;
        }
        return;
      }
      if (msg.type === "error") {
        triggerFallback();
        return;
      }
      if (msg.type === "transcript") {
        const chunk = (msg.text ?? "").trim();
        if (msg.isFinal) {
          if (chunk) {
            const existing = settledParts.join(" ").trim();
            const norm = (s: string) =>
              s
                .toLowerCase()
                .replace(/[^\p{L}\p{N}\s]+/gu, "")
                .replace(/\s+/g, " ")
                .trim();
            // Defensive guard: if a provider sends a cumulative transcript containing
            // what we already settled, replace instead of duplicating the prefix.
            if (existing && norm(chunk).startsWith(norm(existing))) {
              settledParts = [chunk];
            } else {
              settledParts.push(chunk);
            }
          }
          interim = "";
        } else {
          interim = chunk;
        }
        const full = combinedText();
        if (full && full !== lastEmitted) {
          lastEmitted = full;
          options.onWords(full, Boolean(msg.isFinal));
        }
        if (finishing && msg.isFinal) {
          resolveFinish();
        }
      }
    };

    ws.onerror = () => {
      if (!finishing) triggerFallback();
      else resolveFinish();
    };

    ws.onclose = () => {
      if (!finishing && !upstreamReady) {
        triggerFallback();
        return;
      }
      closed = true;
      resolveFinish();
      if (!finishing) triggerFallback();
    };
  })();

  return {
    sendPcm(samples) {
      if (closed || failed || finishing || samples.length === 0) return;
      const buf = floatToLinear16(samples);
      if (socketOpen && ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(buf);
        } catch {
          /* ignore */
        }
      } else if (earlyQueue.length < MAX_EARLY_CHUNKS) {
        earlyQueue.push(buf);
      }
    },
    finish() {
      if (finishing) return Promise.resolve(combinedText());
      finishing = true;
      if (failed || closed) {
        const final = combinedText();
        closeSocket(false);
        return Promise.resolve(final);
      }
      // Instant 0ms finalize when Deepgram already settled all spoken words and nothing is queued.
      if (upstreamReady && !interim && earlyQueue.length === 0) {
        const final = combinedText();
        closeSocket(true);
        return Promise.resolve(final);
      }
      return new Promise<string>((done) => {
        finalizeResolver = (final) => {
          closeSocket(true);
          done(final);
        };
        if (socketOpen && ws && ws.readyState === WebSocket.OPEN) {
          flushEarly();
          try {
            ws.send(JSON.stringify({ type: "Finalize" }));
          } catch {
            resolveFinish();
            return;
          }
        }
        finalizeTimer = window.setTimeout(() => {
          finalizeTimer = 0;
          resolveFinish();
        }, FINALIZE_WAIT_MS);
      });
    },
    cancel() {
      finishing = true;
      resolveFinish();
      closeSocket(false);
    },
    get text() {
      return combinedText();
    },
    get alive() {
      return !failed && !closed;
    }
  };
}

/**
 * Fast post-speech AI auto-correction pass (`POST /polish` on our speech worker).
 * Fixes misheard words, grammar, punctuation, coding/brand terms, and spoken
 * self-corrections while preserving the speaker's exact language(s) (English,
 * Tagalog, Taglish, etc.). Never blocks longer than POLISH_TIMEOUT_MS.
 */
export async function polishCloudSpeech(options: {
  text: string;
  customVocab: string;
  contextHints?: string[];
}): Promise<{ text: string; changed: boolean }> {
  const original = options.text.trim();
  const words = original.split(/\s+/).filter(Boolean).length;
  if (words < 3 || original.length > 2000) {
    return { text: original, changed: false };
  }

  const session = await currentSession().catch(() => null);
  if (!session?.access_token) {
    return { text: original, changed: false };
  }

  const vocab = extractKeyterms(options.customVocab);
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), POLISH_TIMEOUT_MS);
  try {
    const res = await fetch(`${SPEECH_WORKER_ORIGIN}/polish`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: original,
        vocab,
        context: (options.contextHints ?? []).slice(0, 20),
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { text: original, changed: false };
    const data = (await res.json().catch(() => null)) as { ok?: boolean; text?: string; changed?: boolean } | null;
    if (!data?.ok || typeof data.text !== "string" || !data.text.trim()) {
      return { text: original, changed: false };
    }
    const { cleanFillers } = getDictationSettings();
    const polished = cleanDictationText(data.text.trim(), { cleanFillers, customVocab: options.customVocab }) || data.text.trim();
    return { text: polished, changed: polished !== original };
  } catch {
    return { text: original, changed: false };
  } finally {
    window.clearTimeout(timer);
  }
}
