// Chuelo's moves: every action starts and ends on the rest pose (no snapping
// between actions) and stays in sane ranges the whole way through.
//   node --test src/components/mascot-actions.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { GRIP_Y, IDLE_ACTIONS, JUMP_TIME, REST_Y, greet, jump, rest } from "./mascot-actions.ts";

const NUMBERS = ["bodyY", "tilt", "spin", "yaw", "pitch", "follow", "stretch", "happy", "mouth", "wide", "wave", "handsWithBody"];

function poseAt(move, t) {
  const pose = rest();
  move(pose, t);
  return pose;
}

function assertNear(pose, expected, label) {
  for (const key of NUMBERS) {
    assert.ok(Math.abs(pose[key] - expected[key]) < 0.02, `${label}: ${key} is ${pose[key]}, expected ${expected[key]}`);
  }
  for (const hand of ["leftHand", "rightHand"]) {
    for (const i of [0, 1]) {
      assert.ok(Math.abs(pose[hand][i] - expected[hand][i]) < 0.02, `${label}: ${hand}[${i}] is ${pose[hand][i]}`);
    }
  }
}

for (const action of IDLE_ACTIONS) {
  test(`${action.name} starts and ends at rest`, () => {
    assertNear(poseAt(action.apply, 0), rest(), `${action.name} at 0s`);
    assertNear(poseAt(action.apply, action.duration), rest(), `${action.name} at the end`);
  });

  test(`${action.name} stays in range`, () => {
    for (let t = 0; t <= action.duration; t += 0.02) {
      const pose = poseAt(action.apply, t);
      for (const key of NUMBERS) assert.ok(Number.isFinite(pose[key]), `${action.name} ${key} at ${t}`);
      assert.ok(pose.bodyY > -0.5 && pose.bodyY < 2.6, `${action.name} bodyY ${pose.bodyY} at ${t}`);
      assert.ok(pose.stretch > 0.75 && pose.stretch < 1.25, `${action.name} stretch ${pose.stretch} at ${t}`);
      assert.ok(pose.happy >= 0 && pose.happy <= 1.01, `${action.name} happy ${pose.happy} at ${t}`);
    }
  });
}

test("there are six different actions", () => {
  assert.equal(new Set(IDLE_ACTIONS.map((action) => action.name)).size, 6);
});

test("duck really hides the face behind the letters, then pops back up", () => {
  const duck = IDLE_ACTIONS.find((action) => action.name === "duck");
  assert.ok(poseAt(duck.apply, 0.9).bodyY < GRIP_Y, "hidden mid-duck");
  assert.ok(poseAt(duck.apply, 0.9).leftHand[1] === GRIP_Y, "hands keep gripping");
  const peak = Math.max(...Array.from({ length: 60 }, (_, i) => poseAt(duck.apply, 1.25 + i * 0.02).bodyY));
  assert.ok(peak > REST_Y, "pops up past rest (overshoot)");
});

test("the jump lets go, spins once, and lands back", () => {
  const top = poseAt(jump, 0.475);
  assert.ok(top.bodyY > REST_Y + 1, "high in the air");
  assert.equal(top.handsWithBody, 1);
  assert.ok(Math.abs(poseAt(jump, 0.95).spin - Math.PI * 2) < 0.01, "a full turn");
  const end = poseAt(jump, JUMP_TIME);
  assert.ok(Math.abs(end.bodyY - REST_Y) < 0.01 && end.handsWithBody === 0, "back on the letters");
});

test("a hover greets with a raised, waving hand", () => {
  const pose = poseAt(greet, 1);
  assert.ok(pose.rightHand[1] > GRIP_Y + 0.5, "hand up");
  assert.equal(pose.happy, 1);
});
