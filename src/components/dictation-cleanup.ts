// Cleans up spoken words from the microphone before they land in the box or
// in another app: drops silence artifacts, strips English hesitation fillers
// without touching Tagalog particles or natural word repetition, and applies
// the user's own custom words and replacements. Every other word stays as heard:
// the rules that mended self-corrections, stutters, repeated phrases and numbers
// changed ordinary sentences ("Try it, it works." -> "Try it works."), so they
// were taken out on 12 Dec 2026.

export interface VocabRule {
  from: string;
  to: string;
}

export interface ParsedVocab {
  replacements: VocabRule[];
  terms: string[];
}

export interface CleanDictationOptions {
  cleanFillers: boolean;
  customVocab: string;
}

/**
 * Parse newline-separated custom vocabulary entries:
 * - `spoken => Written` or `spoken -> Written` becomes a replacement rule.
 * - A plain word or phrase (`HORMACHUELOS`, `PinoyBoosting`, `Next.js`) fixes casing
 *   and also catches simple space/hyphen-split forms (`pinoy boosting` -> `PinoyBoosting`).
 */
export function parseCustomVocab(raw: string): ParsedVocab {
  const replacements: VocabRule[] = [];
  const terms: string[] = [];
  const seenFrom = new Set<string>();
  const seenTerm = new Set<string>();

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const arrow = line.match(/^(.+?)\s*(?:=>|->)\s*(.+)$/);
    if (arrow) {
      const from = arrow[1].trim();
      const to = arrow[2].trim();
      if (from && to && !seenFrom.has(from.toLowerCase())) {
        seenFrom.add(from.toLowerCase());
        replacements.push({ from, to });
      }
      continue;
    }
    if (!seenTerm.has(line.toLowerCase())) {
      seenTerm.add(line.toLowerCase());
      terms.push(line);
    }
  }

  replacements.sort((a, b) => b.from.length - a.from.length);
  terms.sort((a, b) => b.length - a.length);
  return { replacements, terms };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildFlexiblePattern(phrase: string): string {
  // Turn internal punctuation or CamelCase boundaries into optional space/hyphen gaps
  // so spoken forms like "pinoy boosting" or "next js" still match "PinoyBoosting" / "Next.js".
  const splitCamel = phrase.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const pieces = splitCamel.split(/[\s._\-/]+/).filter(Boolean);
  if (pieces.length <= 1) return escapeRegex(phrase);
  return pieces.map((part) => escapeRegex(part)).join("[\\s.\\-/]*");
}

function buildPhraseRegex(patternBody: string): RegExp {
  // Match whole word/phrase tokens without requiring leading/trailing ASCII letters only.
  return new RegExp(`(^|[^\\p{L}\\p{N}])(${patternBody})(?=$|[^\\p{L}\\p{N}])`, "giu");
}

interface CompiledRule {
  regex: RegExp;
  replacement: string;
}

let cachedVocabRaw: string | null = null;
let cachedVocabRules: CompiledRule[] = [];

function compiledVocabRules(raw: string): CompiledRule[] {
  if (raw === cachedVocabRaw) return cachedVocabRules;
  const vocab = parseCustomVocab(raw);
  const rules: CompiledRule[] = [];
  for (const rule of vocab.replacements) {
    rules.push({ regex: buildPhraseRegex(escapeRegex(rule.from)), replacement: rule.to });
  }
  for (const term of vocab.terms) {
    const exactPattern = escapeRegex(term);
    rules.push({ regex: buildPhraseRegex(exactPattern), replacement: term });
    const flexPattern = buildFlexiblePattern(term);
    if (flexPattern !== exactPattern && (term.length >= 6 || /[^A-Za-z0-9]/.test(term))) {
      rules.push({ regex: buildPhraseRegex(flexPattern), replacement: term });
    }
  }
  cachedVocabRaw = raw;
  cachedVocabRules = rules;
  return rules;
}

/** Remove hesitation fillers ("um", "uh", "erm", "hmm") while leaving Tagalog particles intact. */
function stripFillers(text: string): string {
  let out = text;

  // Standalone hesitations with optional comma right after ("Um, let's..." or "fix, uh, the bug").
  // Intentionally excludes "eh" and "ah" because "eh" is an everyday Tagalog particle.
  out = out.replace(/(^|[\s,(["'])(?:u+m+|u+h+m*|e+r+m+|h+m+|m{3,})(?:,)?(?=$|[\s,.?!;:"')\]])/giu, "$1");

  // Standalone hesitation "you know," at the start of a clause or wrapped in commas.
  out = out.replace(/,\s*you know,\s*/giu, ", ");
  out = out.replace(/(^|[.?!]\s+)you know,\s+/giu, "$1");

  return out;
}

/**
 * Sign-offs Whisper writes for a quiet or noisy stretch, learned from the video
 * captions it was trained on. Nobody dictates them; a bare "Thank you." stays.
 */
const GHOST_LINES = [
  /MBC\s*뉴스\s*[^.!?。]*입니다[.!?。]?/g,
  /(?:Thanks|Thank you)\s+(?:so much\s+)?for watching[.!?]*/gi,
  /(?:Please\s+)?(?:like and subscribe|subscribe to (?:my|the|our) channel)[.!?]*/gi,
  /Subtitles?\s+by\s+the\s+Amara\.org\s+community[.!?]*/gi,
  /ご視聴ありがとうございました[。.!]*/g,
  /구독과\s*좋아요\s*부탁드립니다[.!]*/g,
  /字幕由\s*Amara\.org\s*社区提供/g
];

/**
 * Turn a raw recognizer result into clean text ready to insert or type.
 * Returns `""` when the clip only held silence noise like `[BLANK_AUDIO]` or `♪`.
 */
export function cleanDictationText(raw: string, options: CleanDictationOptions): string {
  raw = GHOST_LINES.reduce((text, ghost) => text.replace(ghost, " "), raw);
  // Drop Whisper hallucinated sound tags and music notes cleanly first.
  const withoutNoise = raw
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/[♪♫]+/g, " ")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(withoutNoise)) return "";

  let text = raw
    .replace(/\[(?:BLANK_AUDIO|NOISE|SILENCE|MUSIC|APPLAUSE|LAUGHTER|INAUDIBLE)\]/gi, " ")
    .replace(/\((?:music|silence|applause|laughter|inaudible|background noise)\)/gi, " ")
    .replace(/[♪♫]+/g, " ")
    .trim()
    .replace(/^[-–—.,…\s]+/, "");

  const startedUpper = /^[A-Z]/.test(text);

  // "So, um, hide the body": an opener said while thinking goes with the "um".
  if (options.cleanFillers) {
    const stripped = text.replace(/^(?:so|well)[,.]?\s+(?:u+m+|u+h+m*|e+r+m+)\b[,.]?\s*/i, "");
    if (/[\p{L}\p{N}]/u.test(stripped)) text = stripped;
    text = stripFillers(text);
  }

  // Tidy whitespace and stray punctuation left behind when leading/middle fillers are removed.
  text = text
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.?!;:])/g, "$1")
    .replace(/^[,;:\s]+/, "")
    .replace(/([.?!]\s+),+\s*/g, "$1")
    .replace(/,\s*([.?!])/g, "$1")
    .trim();

  if (!/[\p{L}\p{N}]/u.test(text.replace(/\[[^\]]*\]|\([^)]*\)/g, ""))) return "";

  // Re-capitalize the first letter if stripping a leading filler left lowercase text.
  if (startedUpper && /^[a-z]/.test(text)) {
    text = text[0].toUpperCase() + text.slice(1);
  }

  // Apply custom vocabulary and spoken replacements last so exact names/casings always win.
  for (const rule of compiledVocabRules(options.customVocab)) {
    text = text.replace(rule.regex, (_, prefix: string) => `${prefix}${rule.replacement}`);
  }

  // Final whitespace tidy in case a replacement trimmed or joined tokens.
  text = text.replace(/\s{2,}/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(text.replace(/\[[^\]]*\]|\([^)]*\)/g, "")) ? text : "";
}
