// node --test chrome-extension/devices.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEVICE_IDS, deviceCommands, nextMode } from "./devices.js";

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.60 Safari/537.36";
const params = (commands, method) => commands.find(([name]) => name === method)?.[1];

test("an iPhone is its size, touch, and Safari on iOS", () => {
  const commands = deviceCommands("iphone", CHROME);
  const metrics = params(commands, "Emulation.setDeviceMetricsOverride");
  assert.equal(metrics.width, 390);
  assert.equal(metrics.height, 844);
  assert.equal(metrics.mobile, true);
  const agent = params(commands, "Emulation.setUserAgentOverride");
  assert.match(agent.userAgent, /iPhone; CPU iPhone OS .* Safari\//);
  assert.doesNotMatch(agent.userAgent, /Chrome\//);
  assert.equal(agent.platform, "iPhone");
  assert.deepEqual(params(commands, "Emulation.setTouchEmulationEnabled"), { enabled: true, maxTouchPoints: 5 });
});

test("an Android phone is Chrome on Android at the browser's own version; a tablet drops Mobile", () => {
  const phone = params(deviceCommands("pixel", CHROME), "Emulation.setUserAgentOverride");
  assert.match(phone.userAgent, /Android .* Chrome\/142\.0\.7444\.60 Mobile Safari/);
  const tablet = params(deviceCommands("galaxy-tab", CHROME), "Emulation.setUserAgentOverride");
  assert.match(tablet.userAgent, /Chrome\/142\.0\.7444\.60 Safari/);
  assert.equal(params(deviceCommands("ipad", CHROME), "Emulation.setUserAgentOverride").platform, "iPad");
});

test("no device takes every override back", () => {
  const commands = deviceCommands(undefined, CHROME);
  assert.deepEqual(
    commands.map(([name]) => name),
    ["Emulation.clearDeviceMetricsOverride", "Emulation.setUserAgentOverride", "Emulation.setTouchEmulationEnabled"],
  );
  assert.equal(params(commands, "Emulation.setUserAgentOverride").userAgent, "");
  assert.equal(params(commands, "Emulation.setTouchEmulationEnabled").enabled, false);
});

test("a tab keeps its device and its checks until told otherwise", () => {
  assert.deepEqual(nextMode(undefined, {}), {});
  assert.deepEqual(nextMode(undefined, { device: " iPhone ", check: true }), { device: "iphone", check: true });
  // The next open says nothing: both stay.
  assert.deepEqual(nextMode({ device: "iphone", check: true }, {}), { device: "iphone", check: true });
  assert.deepEqual(nextMode({ device: "iphone", check: true }, { device: "desktop" }), { check: true });
  assert.deepEqual(nextMode({ device: "iphone", check: true }, { check: false }), { device: "iphone" });
  assert.deepEqual(nextMode({ device: "iphone" }, { device: "pixel" }), { device: "pixel" });
});

test("an unknown device is refused with the ones there are", () => {
  assert.throws(() => nextMode(undefined, { device: "nokia" }), /nokia.*iphone/s);
  assert.ok(DEVICE_IDS.includes("desktop") && DEVICE_IDS.includes("ipad"));
});
