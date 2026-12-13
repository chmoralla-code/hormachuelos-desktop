// Which replies get answer buttons, and the card's title.
//
//   node --test src/components/reply-question.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { closingQuestion, endsOnQuestion } from "./reply-question.ts";

test("an offer that ends in a full stop gets buttons (7 Dec 2026 reply)", () => {
  const reply = [
    "**Heads-up:** to actually stop #99590 you would have to log into the RixeySMM website and cancel it from the order list by hand - or message their support.",
    'Worth asking them why cancel is advertised in their docs but not wired up (their `refill` action even crashes with a PHP error). Say "go" if you want me to add a note in the admin order page so this manual step is not forgotten next time.',
    "",
    "**Page check**",
    "- ✓ `android-shell\\index.html` opens with no errors and shows content",
  ].join("\n");
  assert.equal(endsOnQuestion(reply), true);
  assert.match(closingQuestion(reply), /^Say "go" if you want me to add a note/);
});

test("other offers count too", () => {
  for (const end of [
    "Want me to wire it into the checkout as well.",
    "If you want, I can add tests for it too.",
    "Kung gusto mo, aayusin ko rin yung UI.",
    "Shall I push it now.",
  ]) assert.equal(endsOnQuestion(`Done. The fix is in.\n\n${end}`), true, end);
});

test("an offer inside a closing Heads-up list gets buttons (7 Dec 2026 reply)", () => {
  const reply = [
    "Both pages are live and the app is published.",
    "",
    "**Heads-up**",
    "- I did not run the app or tap the sign-in button, so the first real Google sign-in is still unproven until you try it.",
    "- I made a logo for the Google app but never uploaded it — publishing worked without it. Say **logo** and I will add it.",
    "- The pages are on a free Vercel address (`web-pink-seven-39.vercel.app`). It works fine, but if you want a nicer name, that is one step more.",
  ].join("\n");
  assert.equal(endsOnQuestion(reply), true);
  assert.equal(closingQuestion(reply), "Say logo and I will add it");
});

test("say-a-word offers in other shapes", () => {
  for (const end of [
    'Reply "deploy" to have me ship it.',
    "Type fix all if you want the rest done too.",
    "Say 'add tests' and I'll write them.",
  ]) assert.equal(endsOnQuestion(`Done.\n\n${end}`), true, end);
  assert.equal(endsOnQuestion("Done. I will say more about it in the docs, and the page is live."), false);
});

test("a plain question still works, and its title is the question", () => {
  const reply = "I read the README.\n\nWhat would you like to work on in the project?";
  assert.equal(endsOnQuestion(reply), true);
  assert.equal(closingQuestion(reply), "What would you like to work on in the project?");
});

test("a finished reply with no question or offer gets none", () => {
  assert.equal(endsOnQuestion("Done. The refund is complete and the order shows Cancelled."), false);
  assert.equal(endsOnQuestion("Fixed it. Run `node x.mjs?force=1` to check, see https://a.b/?q=1 for more."), false);
  assert.equal(closingQuestion("All set."), "");
});

test("an offer far above the end does not count", () => {
  const reply = `Want me to do the rest later.\n\n${"The page now loads in one go and the list keeps its order. ".repeat(10)}`;
  assert.equal(endsOnQuestion(reply), false);
});
