/**
 * Whether a reply closes by asking the person something, and what it asks.
 * The answer buttons under a reply (main.ts offerNextPrompt) hang on these.
 *
 * A question is a sentence ending in "?" in the reply's last lines - not one
 * inside code (`a?.b`) or a link (`?page=2`). An offer counts too: models
 * often close with `Say "go" if you want me to...` or "Want me to... ." with a
 * full stop, and those got no buttons (7 Dec 2026).
 */

/** The reply without code, inline code and links: only its own words. */
function prose(reply: string): string {
  return reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .trim();
}

/** A sentence that puts a next step to the person, though it ends in a full stop.
 *  "Say logo and I will add it." counts too: a word or three to say, then what
 *  follows (seen in a closing "Heads-up" list, 7 Dec 2026). */
const OFFER =
  /(\bsay\s+["“'*_]*(go|yes|ok)\b|\b(say|type|reply)\s+["“'*_]*[\w-]+(\s+[\w-]+){0,2}["”'*_]*\s+(and\s+i\b|if\s+you\s+(want|like|'d\s+like)\b|to\s+have\s+me\b)|\b(want|would you like)\s+me\s+to\b|\bshall\s+i\b|\bshould\s+i\b|\bif\s+you\s+(want|like|'d\s+like),?\s+(i\s+can|i'll|i\s+will)\b|\bkung\s+gusto\s+mo\b|\bgusto\s+mo\s+bang?\b)/i;

/** The sentences in the reply's last lines, newest last, markdown stripped. */
function closingSentences(reply: string, span: number): string[] {
  const words = prose(reply)
    .slice(-span)
    .replace(/[*_#>]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  return words.match(/[^.!?\n]+[.!?]?/g)?.map((sentence) => sentence.trim()).filter(Boolean) ?? [];
}

/** The offer among the reply's closing sentences, if there is one. */
function closingOffer(reply: string): string {
  return closingSentences(reply, 400).filter((sentence) => OFFER.test(sentence)).pop() ?? "";
}

/** Whether a reply closes by asking the person something, or offering a next step. */
export function endsOnQuestion(reply: string): boolean {
  const tail = prose(reply).slice(-400);
  return /\?(?=["'”’)*_]*(\s|$))/.test(tail) || closingOffer(reply) !== "";
}

/** The question a reply closes on, as plain text for the card's title: the
 *  last sentence that ends in a question mark, else the offer it closes on.
 *  Empty when none is found. */
export function closingQuestion(reply: string): string {
  const stripped = reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  const sentences = stripped.slice(-600).match(/[^.!?\n]*\?/g) ?? [];
  let last = (sentences.pop() ?? "")
    .replace(/^[\s\-\d.)]+/, "")
    .replace(/^(question|q)\s*:\s*/i, "")
    .trim();
  if (!last) last = closingOffer(reply).replace(/^[\s\-\d.)]+/, "").replace(/[.!]+$/, "").trim();
  // A long question that lists its own options keeps only its core: the words
  // before the first dash, colon or bracket ("Which style should it feel like?").
  if (last.length > 120) {
    const cut = last.slice(15).search(/\s[—–-]\s|:|\(/);
    last = cut < 0 ? "" : `${last.slice(0, cut + 15).trim()}${last.endsWith("?") ? "?" : ""}`;
  }
  if (last.length > 120) return "";
  return last.charAt(0).toUpperCase() + last.slice(1);
}
