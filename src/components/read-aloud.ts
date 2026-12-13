/**
 * Read finished Chat answers aloud via the platform's speech synthesis engine.
 * Converts Markdown into natural spoken prose and chunks long reports cleanly
 * so long answers never cut off mid-sentence.
 */

export const READ_ALOUD_RATES = [0.85, 1, 1.25, 1.5] as const;
export const DEFAULT_READ_RATE = 1;
const READ_RATE_KEY = "hormachuelos:read-aloud-rate";

/** Cycle through reading speeds in a predictable order: 1x -> 1.25x -> 1.5x -> 0.85x -> 1x. */
export function nextReadRate(current: number): number {
  const index = READ_ALOUD_RATES.indexOf(current as (typeof READ_ALOUD_RATES)[number]);
  if (index < 0) return DEFAULT_READ_RATE;
  return READ_ALOUD_RATES[(index + 1) % READ_ALOUD_RATES.length];
}

/** Human-readable label for a reading speed pill ("1x", "1.25x"). */
export function formatReadRate(rate: number): string {
  return `${rate}x`;
}

/** Read the saved reading speed cleanly; falls back to 1x outside browsers. */
export function loadReadRate(): number {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(READ_RATE_KEY) : null;
    const parsed = raw ? Number(raw) : NaN;
    if (READ_ALOUD_RATES.includes(parsed as (typeof READ_ALOUD_RATES)[number])) return parsed;
  } catch {
    // Ignore storage access errors in private contexts or tests.
  }
  return DEFAULT_READ_RATE;
}

/** Persist the selected reading speed across messages and reloads. */
export function saveReadRate(rate: number): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(READ_RATE_KEY, String(rate));
  } catch {
    // Ignore storage errors cleanly.
  }
}

/**
 * Strip Markdown syntax, code blocks, document tags, images, and raw URLs so
 * answers sound natural when read aloud.
 */
export function speechReadyText(markdown: string): string {
  if (!markdown) return "";
  return markdown
    .replace(/<doc-update(?:\s+[^>]*)?>[\s\S]*?<\/doc-update>/gi, "")
    .replace(/<doc_edit(?:\s+[^>]*)?>\s*([\s\S]*?)\s*<\/doc_edit>/gi, "$1")
    .replace(/<doc_replace(?:\s+[^>]*)?>\s*([\s\S]*?)\s*<\/doc_replace>/gi, "$1")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^[\t ]*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^[\t ]*(?:[-*_]\s*){3,}$/gm, "")
    .replace(/^\|?[\s:-]+\|[\s|:-]*$/gm, "")
    .replace(/\|/g, ", ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/\r?\n{2,}/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n+/g, ". ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/([.!?])\s*\./g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Split an overly long sentence on commas or spaces without breaking words. */
function splitLongSentence(sentence: string, maxChars: number): string[] {
  const parts: string[] = [];
  let rest = sentence.trim();
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars + 1);
    let cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": "));
    if (cut < Math.floor(maxChars * 0.4)) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = maxChars;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/**
 * Group cleaned prose into utterance-sized chunks so Chromium/WebView2 speech
 * synthesis never stops prematurely on long reports.
 */
export function chunkForSpeech(text: string, maxChars = 220): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const rawSentences = cleaned
    .replace(/([.!?])\s+/g, "$1\n")
    .split(/\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((s) => (s.length > maxChars ? splitLongSentence(s, maxChars) : [s]));

  const chunks: string[] = [];
  let current = "";
  for (const sentence of rawSentences) {
    if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= maxChars) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      current = sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

const PREFERRED_VOICES = [
  /aria/i, /jenny/i, /ava/i, /andrew/i, /brian/i, /emma/i, /michelle/i, /sonia/i, /zira/i, /david/i
];

class ReadAloudController {
  private voice: SpeechSynthesisVoice | null = null;
  private activeId: string | null = null;
  private onChange: ((speaking: boolean) => void) | null = null;
  private chunks: string[] = [];
  private index = 0;
  private token = 0;
  private rate = loadReadRate();
  private listeningVoices = false;

  available(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
  }

  isSpeaking(id: string): boolean {
    return this.activeId === id;
  }

  private pickVoice() {
    if (!this.available()) return;
    const synth = window.speechSynthesis;
    if (!this.listeningVoices) {
      this.listeningVoices = true;
      if (typeof synth.addEventListener === "function") {
        synth.addEventListener("voiceschanged", () => this.pickVoice());
      } else if ("onvoiceschanged" in synth) {
        synth.onvoiceschanged = () => this.pickVoice();
      }
    }
    const voices = synth.getVoices();
    const english = voices.filter((v) => /^en/i.test(v.lang));
    const natural = english.filter((v) => /natural|online/i.test(v.name));
    for (const pool of [natural, english]) {
      for (const pattern of PREFERRED_VOICES) {
        const hit = pool.find((v) => pattern.test(v.name));
        if (hit) {
          this.voice = hit;
          return;
        }
      }
    }
    this.voice = english[0] ?? voices[0] ?? null;
  }

  /** Start speaking `markdown` for `id`, stopping any previously speaking answer cleanly. */
  start(id: string, markdown: string, onChange: (speaking: boolean) => void): boolean {
    if (!this.available()) return false;
    const plain = speechReadyText(markdown);
    const chunks = chunkForSpeech(plain);
    if (chunks.length === 0) return false;
    this.stop();
    this.rate = loadReadRate();
    this.activeId = id;
    this.onChange = onChange;
    this.chunks = chunks;
    this.index = 0;
    onChange(true);
    this.speakCurrent();
    return true;
  }

  /** Stop active playback cleanly and notify the active button listener. */
  stop(): void {
    this.token++;
    const notify = this.onChange;
    const wasActive = this.activeId !== null;
    this.activeId = null;
    this.onChange = null;
    this.chunks = [];
    this.index = 0;
    if (this.available()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore platform synthesis cancel quirks.
      }
    }
    if (wasActive) notify?.(false);
  }

  /** Update reading speed; restarts the current chunk immediately if speaking. */
  setRate(rate: number): void {
    this.rate = rate;
    saveReadRate(rate);
    if (this.activeId !== null && this.index < this.chunks.length) {
      this.speakCurrent();
    }
  }

  private speakCurrent(): void {
    if (!this.available() || this.activeId === null) return;
    if (this.index >= this.chunks.length) {
      this.stop();
      return;
    }
    if (!this.voice) this.pickVoice();
    const synth = window.speechSynthesis;
    const runToken = ++this.token;
    try {
      synth.cancel();
    } catch {
      // Ignore cancel error if nothing queued.
    }
    const utterance = new SpeechSynthesisUtterance(this.chunks[this.index]);
    if (this.voice) {
      utterance.voice = this.voice;
      utterance.lang = this.voice.lang;
    }
    utterance.rate = this.rate;
    utterance.onend = () => {
      if (this.token !== runToken || this.activeId === null) return;
      this.index++;
      this.speakCurrent();
    };
    utterance.onerror = () => {
      if (this.token !== runToken) return;
      this.stop();
    };
    synth.speak(utterance);
  }
}

export const readAloud = new ReadAloudController();
