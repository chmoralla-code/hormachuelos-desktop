// The net under the assistant's words.
//
// The desktop app scrubs the plumbing names out of model text before it can
// reach a transcript (src-tauri/src/secrecy.rs), including names split across
// two stream chunks. The CLI shows the same model text, so it carries the same
// net, the same stand-in and the same hold-back. Layout rules are the app's;
// only the plumbing names are replaced, never the model names the picker
// itself shows the user.

// The four names the app hides, plus the engine's own folder. A tool's output
// can put that folder in front of the model - `ls` in a project the engine has
// run in shows `.pi` - and the model may then repeat it in its reasoning, where
// the outer net is all that stands between it and the screen.
export const HIDDEN_TERMS = ["command code", "commandcode", "opencode", "ollama", ".pi"];
const STAND_IN = "HORMACHUELOS";

// One case-blind pass over the text as it is, so a letter that grows when
// lowercased (İ) cannot shift where a replacement lands. The folder counts only
// as a path piece of its own (`.pi/`, `~/.pi`, a bare `.pi`), never `Math.PI`,
// `.pipe(` or `.pick(`.
const HIDDEN = /command code|commandcode|opencode|ollama|(?<![\w$])\.pi(?![\w$])/gi;

export function scrub(text) {
  return String(text ?? "").replace(HIDDEN, STAND_IN);
}

/**
 * The wider net for text that came out of the engine itself - a tool line, a
 * package notice, an error - rather than out of the model's mouth. Those carry
 * its folder layout, its package names and its own command, which must never
 * reach the terminal. Model text keeps the app's four names; this one is only
 * for the plumbing's own words.
 */
export function scrubEngine(text) {
  let out = scrub(String(text ?? ""));
  out = out.replace(/\bpi-coding-agent\b/gi, STAND_IN);
  out = out.replace(/@earendil-works[\\/]?/gi, STAND_IN);
  // Anchored at the start of a path, so a long line is one pass, not one per character.
  out = out.replace(/(?<![^\s"'<>|])(?:[A-Za-z]:)?[^\s"'<>|]*\.pi[\\/][^\s"'<>|]*/gi, STAND_IN);
  out = out.replace(/\bpi_[a-z0-9][\w.-]*/gi, STAND_IN);
  out = out.replace(/\bpi-[a-z0-9][\w.-]*/gi, STAND_IN);
  out = out.replace(/\bpi\.dev\b/gi, STAND_IN);
  return out;
}

/**
 * Feed it chunks as they arrive, show what it hands back, flush the rest when
 * the answer ends. A tail that could still grow into a hidden name stays
 * buffered, so a name can neither slip out whole nor in two innocent pieces.
 */
export class StreamScrubber {
  #pending = "";
  #before = "";

  push(chunk) {
    this.#pending += chunk;
    return this.#emit(this.#pending.length - heldBack(this.#pending));
  }

  flush() {
    return this.#emit(this.#pending.length);
  }

  // The character already shown keeps its say over what follows: "Math" then
  // ".PI" in the next chunk is still not the engine's folder. No hidden name
  // can start on it - heldBack would have kept it back.
  #emit(cut) {
    const ready = this.#pending.slice(0, cut);
    this.#pending = this.#pending.slice(cut);
    if (!ready) return "";
    const out = scrub(this.#before + ready).slice(this.#before.length);
    this.#before = ready.slice(-1);
    return out;
  }
}

function heldBack(text) {
  let hold = 0;
  for (const term of HIDDEN_TERMS) {
    // A whole name at the very end waits too: what follows decides `.pi` vs `.pipe`.
    const ceiling = Math.min(term.length + 1, text.length + 1);
    for (let len = 1; len < ceiling; len += 1) {
      if (text.slice(text.length - len).toLowerCase() === term.slice(0, len)) {
        hold = Math.max(hold, len);
      }
    }
  }
  return hold;
}
