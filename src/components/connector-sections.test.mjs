// The composer's Connectors menu: what goes under Connected and Not connected.
//   node --test src/components/connector-sections.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatConnectors, connectorDetail, connectorSections, connectorsOn } from "./connector-sections.ts";

function added(id, catalog, state, enabled = true) {
  return { id, name: id, catalog, kind: "http", enabled, auth: "", state, error: null, tools: [], hasSecrets: true, signedIn: false };
}

function entry(id) {
  return { id, name: id, summary: "", setupUrl: "", needsNode: false, signIn: true, fields: [] };
}

test("added connectors sit under connected, a waiting sign-in and the gallery under not connected", () => {
  const list = [added("rb", "roblox-studio", "connected"), added("sb", "supabase", "off", false), added("nt", "notion", "signin")];
  const catalog = ["roblox-studio", "notion", "custom", "figma", "github", "vercel", "canva", "linear"].map(entry);
  const { connected, signIn, gallery } = connectorSections(list, catalog);
  assert.deepEqual(connected.map((c) => c.id), ["rb", "sb"]);
  assert.deepEqual(signIn.map((c) => c.id), ["nt"]);
  // Not the ones already added, never "custom", and only the first few.
  assert.deepEqual(gallery.map((e) => e.id), ["figma", "github", "vercel", "canva"]);
  assert.deepEqual(connectorSections([], catalog, 2).gallery.map((e) => e.id), ["roblox-studio", "notion"]);
});

test("the Chat side lists only the connectors it may use, and every hand-added one", () => {
  const list = [
    added("nt", "notion", "connected"),
    added("nt-2", "notion", "signin"),
    added("rb", "roblox-studio", "connected"),
    added("mine", "custom-url", "connected"),
    added("tool", "custom-command", "off", false)
  ];
  const catalog = ["roblox-studio", "notion", "custom-url", "figma", "github", "linear"].map(entry);
  const chat = chatConnectors(list, catalog, ["notion", "github", "linear"]);
  assert.deepEqual(chat.added.map((c) => c.id), ["nt", "nt-2", "mine", "tool"]);
  // The gallery offers only the ones Chat may use, never a hand-added kind.
  assert.deepEqual(chat.catalog.map((e) => e.id), ["notion", "github", "linear"]);
  assert.equal(connectorsOn(chat.added), 2);
});

test("the count is the connectors switched on and not waiting for a sign-in", () => {
  assert.equal(connectorsOn([added("a", "x", "connected"), added("b", "y", "error"), added("c", "z", "off", false), added("d", "w", "signin")]), 2);
  assert.equal(connectorsOn([]), 0);
});

test("a connected row says only what is wrong", () => {
  assert.equal(connectorDetail(added("a", "x", "connected")), undefined);
  assert.equal(connectorDetail(added("a", "x", "off", false)), undefined);
  assert.equal(connectorDetail(added("a", "x", "starting")), "Connecting…");
  assert.match(connectorDetail(added("a", "x", "error")), /Not working/);
});
