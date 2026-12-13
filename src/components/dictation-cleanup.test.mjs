// Voice dictation text cleanup & custom vocabulary: node --test src/components/dictation-cleanup.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanDictationText, parseCustomVocab } from "./dictation-cleanup.ts";

test("strips English hesitation fillers and re-capitalizes cleaned sentence", () => {
  const out = cleanDictationText("Um, uh, can you fix the login button?", {
    cleanFillers: true,
    customVocab: ""
  });
  assert.equal(out, "Can you fix the login button?");
});

test("keeps Tagalog particles and natural Tagalog repetition untouched", () => {
  const raw = "Gawa ka ng button eh, ano ano ba ang kailangan sa page?";
  const out = cleanDictationText(raw, {
    cleanFillers: true,
    customVocab: ""
  });
  assert.equal(out, raw);
});

test("applies spoken replacement rules and custom vocabulary casing", () => {
  const vocab = ["horma chelos => HORMACHUELOS", "PinoyBoosting", "Next.js"].join("\n");
  const parsed = parseCustomVocab(vocab);
  assert.equal(parsed.replacements.length, 1);
  assert.equal(parsed.terms.length, 2);

  const out = cleanDictationText("Um, check horma chelos and pinoy boosting on next js", {
    cleanFillers: true,
    customVocab: vocab
  });
  assert.equal(out, "Check HORMACHUELOS and PinoyBoosting on Next.js");
});

test("drops silence hallucinations and noise-only clips", () => {
  assert.equal(cleanDictationText("[BLANK_AUDIO]", { cleanFillers: true, customVocab: "" }), "");
  assert.equal(cleanDictationText("♪ ♪", { cleanFillers: true, customVocab: "" }), "");
  assert.equal(cleanDictationText("(music)", { cleanFillers: true, customVocab: "" }), "");
});

test("respects cleanFillers=false while still applying noise filtering and custom vocab", () => {
  const out = cleanDictationText("Um, test next js please", {
    cleanFillers: false,
    customVocab: "Next.js"
  });
  assert.equal(out, "Um, test Next.js please");
});

test("drops the sign-offs Whisper invents for near-silence, keeps real words", () => {
  const options = { cleanFillers: true, customVocab: "" };
  assert.equal(cleanDictationText("MBC 뉴스 김정은입니다.", options), "");
  assert.equal(cleanDictationText(" Thanks for watching!", options), "");
  assert.equal(cleanDictationText("Subtitles by the Amara.org community", options), "");
  assert.equal(cleanDictationText("ご視聴ありがとうございました", options), "");
  assert.equal(
    cleanDictationText("Please add a dark mode switch. Thank you for watching.", options),
    "Please add a dark mode switch."
  );
  assert.equal(cleanDictationText("Thank you.", options), "Thank you.");
  assert.equal(cleanDictationText("Add a subscribe button to the footer.", options), "Add a subscribe button to the footer.");
  assert.equal(cleanDictationText("Please like and subscribe.", options), "");
});

const said = (text) => cleanDictationText(text, { cleanFillers: true, customVocab: "" });

test("every word but a filler stays as heard: no self-corrections, stutters, repeats or numbers", () => {
  for (const text of [
    "Try it, it works.",
    "Thank you, you are the best.",
    "I I want the the app to work.",
    "Send it on Monday, no wait, send it on Tuesday.",
    "I'm running late, sorry, traffic.",
    "Add a logout button, make that red.",
    "The tests are failing. Wait, I see it.",
    "Okay na yung design, ay hindi pa pala tapos.",
    "Let's go, let's go!",
    "Dig it six feet deep by two thirty.",
    "Set the limit at 250.",
    "Make the border 2 mm thick.",
    "Tapos na, na-save ko na yung file."
  ]) {
    assert.equal(said(text), text);
  }
  assert.equal(said("Okay, um, I'll do it tomorrow."), "Okay, I'll do it tomorrow.");
});
