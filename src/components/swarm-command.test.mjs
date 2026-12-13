// /swarm in the chat box: node --test src/components/swarm-command.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { helperChoice, helperSave, isSwarmCommand, swarmRefusal, swarmRest } from "./swarm-command.ts";

const ready = { words: "build the shop site", hasProject: true, freeModel: false, mode: "build" };

test("a /swarm the app can run is not refused", () => {
  assert.equal(swarmRefusal(ready), null);
  for (const mode of ["none", "plan", "ask", "build", "ultra"]) {
    assert.equal(swarmRefusal({ ...ready, mode }), null, mode);
  }
});

test("each reason /swarm cannot run gets its own note, in order", () => {
  assert.equal(swarmRefusal({ ...ready, words: "  " }), "Type the task after /swarm");
  assert.equal(swarmRefusal({ ...ready, hasProject: false }), "Open a project first - helpers split the work by files");
  assert.equal(swarmRefusal({ ...ready, freeModel: true }), "Helpers don't run on free models - pick another model");
  for (const mode of ["fast", "agentic", "motion"]) {
    assert.equal(swarmRefusal({ ...ready, mode }), "/swarm works in Build, Ultra, Plan and Ask - switch mode first", mode);
  }
  // No words is said first, whatever else is missing.
  assert.equal(swarmRefusal({ words: "", hasProject: false, freeModel: true, mode: "fast" }), "Type the task after /swarm");
});

test("/swarm is known with files attached too, and nothing else is", () => {
  assert.equal(isSwarmCommand("/swarm build the shop site"), true);
  assert.equal(isSwarmCommand("  /swarm\nbuild it"), true);
  assert.equal(isSwarmCommand("/swarm"), true);
  assert.equal(isSwarmCommand("/swarmy build it"), false);
  assert.equal(isSwarmCommand("please /swarm this"), false);
  assert.equal(isSwarmCommand("/plan build it"), false);
});

test("the Helpers at once choice reads Automatic first and saves it with its own flag", () => {
  assert.equal(helperChoice({ swarmAuto: true, swarmWorkers: 8 }), "auto");
  assert.equal(helperChoice({ swarmWorkers: 4 }), 4);
  assert.equal(helperChoice({}), 0);
  assert.deepEqual(helperSave("auto"), [0, true]);
  assert.deepEqual(helperSave("4"), [4, false]);
  assert.deepEqual(helperSave(2), [2, false]);
  assert.deepEqual(helperSave("nonsense"), [0, false]);
});

test("a sent /swarm message splits into the word and the task as typed", () => {
  assert.equal(swarmRest("/swarm study this project"), " study this project");
  assert.equal(swarmRest("  /swarm\nbuild it"), "\nbuild it");
  assert.equal(swarmRest("/swarm"), "");
  assert.equal(swarmRest("/swarmy study"), null);
  assert.equal(swarmRest("study /swarm"), null);
});
