import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunGuard } from "./run-guard.ts";

function guardOver(run) {
  const settled = [];
  const guard = createRunGuard({
    runs: () => [run],
    isActive: async () => false,
    stop: async () => {},
    settle: (id) => settled.push(id)
  });
  return { guard, settled };
}

test("a chat that shows a run the backend lacks is ended after three checks", async () => {
  const { guard, settled } = guardOver({ id: "a", running: true });
  await guard.checkNow();
  await guard.checkNow();
  assert.deepEqual(settled, []);
  await guard.checkNow();
  assert.deepEqual(settled, ["a"]);
});

test("a chat waiting on a card before its send starts is not ended", async () => {
  const { guard, settled } = guardOver({ id: "a", running: true, asking: true });
  for (let i = 0; i < 6; i += 1) await guard.checkNow();
  assert.deepEqual(settled, []);
});

test("the strikes start over when the card is answered", async () => {
  const run = { id: "a", running: true, asking: true };
  const { guard, settled } = guardOver(run);
  for (let i = 0; i < 6; i += 1) await guard.checkNow();
  run.asking = false;
  await guard.checkNow();
  await guard.checkNow();
  assert.deepEqual(settled, []);
  await guard.checkNow();
  assert.deepEqual(settled, ["a"]);
});

test("a chat still running pre-flight setup before the backend run starts is not ended", async () => {
  const { guard, settled } = guardOver({ id: "a", running: true, starting: true });
  for (let i = 0; i < 6; i += 1) await guard.checkNow();
  assert.deepEqual(settled, []);
});

test("the strikes start over once pre-flight setup finishes", async () => {
  const run = { id: "a", running: true, starting: true };
  const { guard, settled } = guardOver(run);
  for (let i = 0; i < 6; i += 1) await guard.checkNow();
  run.starting = false;
  await guard.checkNow();
  await guard.checkNow();
  assert.deepEqual(settled, []);
  await guard.checkNow();
  assert.deepEqual(settled, ["a"]);
});
