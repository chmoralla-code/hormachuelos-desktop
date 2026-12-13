// The Chat / Code side: remembered, sent as a Chat run, and never published.
//   node --test src/side.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAT_REMOTE_SCOPE, chatRunArgs, effortKey, loadChatEffort, loadModelEfforts, loadSide, publishes, publishesToPhone, saveChatEffort, saveModelEfforts, saveSide } from "./side.ts";

/** A Storage stand-in: just the two calls side.ts uses. */
function memoryStorage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value))
  };
}

test("bridge chats show on the phone but never go to Chrome", () => {
  assert.equal(publishesToPhone("bridge"), true);
  assert.equal(publishesToPhone("bridge", true), false);
  assert.equal(publishes("bridge"), false);
  assert.equal(publishesToPhone("code"), true);
});

test("the bridge side survives a reload, and an unknown side is code", () => {
  const storage = memoryStorage();
  saveSide(storage, "bridge");
  assert.equal(loadSide(storage), "bridge");
  storage.setItem("hm.side", "sideways");
  assert.equal(loadSide(storage), "code");
});

test("the side defaults to code and survives a reload", () => {
  const storage = memoryStorage();
  assert.equal(loadSide(storage), "code");
  assert.equal(loadSide(null), "code");
  saveSide(storage, "chat");
  assert.equal(loadSide(storage), "chat");
  saveSide(storage, "code");
  assert.equal(loadSide(storage), "code");
  const throwing = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    }
  };
  assert.equal(loadSide(throwing), "code");
  assert.doesNotThrow(() => saveSide(throwing, "chat"));
});

test("a chat run carries the chat profile and no project or custom mode", () => {
  const args = chatRunArgs({ model: "hormachuelos-chat", customModeName: "X", project: "C:\\p" }, true);
  assert.equal(args.profile, "chat");
  assert.equal(args.project, null);
  assert.equal(args.customModeName, undefined);
  assert.equal(args.customModeInstructions, undefined);
  assert.equal(args.scoped, true);
  assert.equal(args.swarm, false);
  assert.equal(args.chatReadLocal, true);
  assert.equal(args.model, "hormachuelos-chat");
  assert.equal(args.chatEffort, "high");
  assert.equal(chatRunArgs({}, false).chatReadLocal, false);
  assert.equal(chatRunArgs({}, false, "low").chatEffort, "low");
  // The chat's group rides along by id; the engine reads its instructions and files.
  assert.equal(chatRunArgs({}, false, "low", "g1").chatGroup, "g1");
  assert.equal(chatRunArgs({}, false, "low", "").chatGroup, undefined);
  assert.equal(chatRunArgs({}, false).chatGroup, undefined);
  assert.equal("chatInstructions" in chatRunArgs({}, false, "low", "g1"), false);
});

test("the chat effort defaults to high, survives a reload and never borrows the code side's level", () => {
  const storage = memoryStorage();
  assert.equal(loadChatEffort(storage), "high");
  assert.equal(loadChatEffort(null), "high");
  saveChatEffort(storage, "max");
  assert.equal(loadChatEffort(storage), "max");
  assert.equal(storage.getItem("hm.side"), null);
  const throwing = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    }
  };
  assert.equal(loadChatEffort(throwing), "high");
  assert.doesNotThrow(() => saveChatEffort(throwing, "low"));
});

test("chat-side chats stay out of Chrome but publish to the phone unless ephemeral", () => {
  assert.equal(CHAT_REMOTE_SCOPE, "__chat__");
  assert.equal(publishes("chat"), false);
  assert.equal(publishes("code"), true);
  assert.equal(publishesToPhone("chat", false), true);
  assert.equal(publishesToPhone("code", false), true);
  assert.equal(publishesToPhone("chat", true), false);
});

test("each model keeps its own effort: a pick for one never moves another", () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  assert.deepEqual(loadModelEfforts(storage), {});
  const efforts = { [effortKey("code", "hormachuelos", "claude-opus-5-5-house")]: "max" };
  efforts[effortKey("code", "hormachuelos", "deepseek-v4.1-flash")] = "high";
  saveModelEfforts(storage, efforts);
  const back = loadModelEfforts(storage);
  assert.equal(back["code:hormachuelos/claude-opus-5-5-house"], "max");
  assert.equal(back["code:hormachuelos/deepseek-v4.1-flash"], "high");
  assert.equal(effortKey("chat", "hormachuelos", "m"), "chat:m");
  store.set("hm.modelEfforts", "not json");
  assert.deepEqual(loadModelEfforts(storage), {});
});
