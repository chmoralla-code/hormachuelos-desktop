// node --test chrome-extension/relay-crypto.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { cut, loadIdentity, makeJoiner, makeSealer, MAX_AGE_MS, pairCode } from "./relay-crypto.js";

async function side() {
  let saved = null;
  const identity = await loadIdentity(null, (pair) => (saved = pair));
  return { identity, saved, sealer: makeSealer(identity) };
}

test("a stored key comes back as the same identity", async () => {
  const { identity, saved } = await side();
  const again = await loadIdentity(saved, () => assert.fail("must not make a new key"));
  assert.equal(again.pub, identity.pub);
});

test("both sides show the same six digits; another key shows others", async () => {
  const [app, chrome, other] = await Promise.all([side(), side(), side()]);
  const code = await pairCode(app.identity.pub, chrome.identity.pub);
  assert.match(code, /^\d{3} \d{3}$/);
  assert.equal(await pairCode(chrome.identity.pub, app.identity.pub), code);
  assert.notEqual(await pairCode(app.identity.pub, other.identity.pub), code);
});

test("a sealed message opens only for its pair, its direction, and once", async () => {
  const [app, chrome, stranger] = await Promise.all([side(), side(), side()]);
  const text = await app.sealer.seal(chrome.identity.pub, "chrome", { id: 7, action: "open" });
  assert.equal(await stranger.sealer.open(app.identity.pub, "chrome", text), null, "a third key cannot open it");
  assert.equal(await chrome.sealer.open(app.identity.pub, "app", text), null, "sent back the other way it is refused");
  assert.deepEqual(await chrome.sealer.open(app.identity.pub, "chrome", text), { id: 7, action: "open" });
  assert.equal(await chrome.sealer.open(app.identity.pub, "chrome", text), null, "a replay is refused");
});

test("two copies of one message arriving together open once", async () => {
  const [app, chrome] = await Promise.all([side(), side()]);
  const text = await app.sealer.seal(chrome.identity.pub, "chrome", { id: 7, action: "type" });
  const opened = await Promise.all([1, 2, 3].map(() => chrome.sealer.open(app.identity.pub, "chrome", text)));
  assert.equal(opened.filter((message) => message !== null).length, 1, "a typed word must not go in once per copy");
  assert.equal(await chrome.sealer.open(app.identity.pub, "chrome", text), null, "and a later copy is still a replay");
});

test("a stranger's own seal is refused as coming from the paired app", async () => {
  const [app, chrome, stranger] = await Promise.all([side(), side(), side()]);
  const forged = await stranger.sealer.seal(chrome.identity.pub, "chrome", { id: 1 });
  assert.equal(await chrome.sealer.open(app.identity.pub, "chrome", forged), null);
});

test("an old message is refused", async () => {
  const [app, chrome] = await Promise.all([side(), side()]);
  const text = await app.sealer.seal(chrome.identity.pub, "chrome", { id: 1 });
  assert.equal(await chrome.sealer.open(app.identity.pub, "chrome", text, Date.now() + MAX_AGE_MS + 5000), null);
});

test("pieces join back in any order; bad pieces are ignored", () => {
  const text = "x".repeat(250) + "end";
  const pieces = cut(text, 100);
  assert.equal(pieces.length, 3);
  const joiner = makeJoiner();
  assert.equal(joiner.add(pieces[2]), null);
  assert.equal(joiner.add({ ...pieces[0], of: 9 }), null, "a piece that disagrees on the count is dropped");
  assert.equal(joiner.add(pieces[0]), null);
  assert.equal(joiner.add(pieces[1]), text);
  assert.equal(joiner.add({ key: "k", n: 5, of: 2, data: "" }), null);
});
