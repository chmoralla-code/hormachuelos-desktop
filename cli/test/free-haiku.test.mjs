// Free Haiku on the CLI's plain path: the gateway's refusals reach the user in
// its own words, once, and only the house gateway hears this PC's id.
//
//   node --test cli/test/free-haiku.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { deviceFingerprint } from "../src/cloud.mjs";
import { chatStream, CLI_USER_AGENT, FREE_HAIKU_MODEL, freeHaikuRefusal } from "../src/llm.mjs";

const USED_UP = "Free Haiku time is used up for today - it comes back at midnight (Manila time). Upgrade for more time.";
const NO_TEMP_INBOX = "Free Haiku needs a real email address - temporary inboxes cannot use it.";

/** Every request chatStream sends, answered with `status` and `message`. */
async function run(provider, model, status, message) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url, headers: init.headers });
    return new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json" } });
  };
  let error = null;
  try {
    const stream = chatStream({ provider, model, apiKey: "token", effort: "medium", system: "s", messages: [{ role: "user", content: "hi" }] });
    for await (const _ of stream) {
      /* nothing streams on a refusal */
    }
  } catch (caught) {
    error = caught;
  } finally {
    globalThis.fetch = realFetch;
  }
  return { sent, error };
}

test("a refusal is found inside whatever wraps it", () => {
  assert.equal(freeHaikuRefusal(`429 {"error":{"message":"${USED_UP}"}}`), USED_UP);
  const tooLong = "This chat is too long for Haiku 5.5 - start a new chat to keep going";
  assert.equal(freeHaikuRefusal(`400 ${tooLong}`), tooLong);
  assert.equal(freeHaikuRefusal("The model is busy right now (429)."), null);
});

test("the gateway's wording since the second free name is a refusal too", () => {
  const usedUp = "Free time is used up for today - it comes back at midnight (Manila time). Upgrade for more time.";
  assert.equal(freeHaikuRefusal(`403 {"error":{"message":"${usedUp}"}}`), usedUp);
  const tooLong = "This chat is too long for the free models - start a new chat to keep going";
  assert.equal(freeHaikuRefusal(`400 ${tooLong}`), tooLong);
});

test("a 429 refusal is said as is and never retried", async () => {
  const { sent, error } = await run("hormachuelos", FREE_HAIKU_MODEL, 429, USED_UP);
  assert.equal(error?.message, USED_UP);
  assert.equal(sent.length, 1);
});

test("a 403 refusal is not a sign-in problem and skips the backup gateway", async () => {
  const { sent, error } = await run("hormachuelos", FREE_HAIKU_MODEL, 403, NO_TEMP_INBOX);
  assert.equal(error?.message, NO_TEMP_INBOX);
  assert.equal(sent.length, 1);
});

test("only the house gateway hears this PC's id and CLI user agent", async () => {
  const house = await run("hormachuelos", FREE_HAIKU_MODEL, 400, "nope");
  const other = await run("ollama", "gpt-oss:120b", 400, "nope");
  const id = deviceFingerprint();
  if (id) assert.equal(house.sent[0].headers["x-horma-device"], id);
  assert.equal(house.sent[0].headers["user-agent"], CLI_USER_AGENT);
  assert.equal(other.sent[0].headers["x-horma-device"], undefined);
  assert.equal(other.sent[0].headers["user-agent"], undefined);
});
