// The sidebar's Pinned / Today / Yesterday / This week / Older labels.
//   node --test src/components/sidebar-sections.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { elapsedLabel, sectionFor, sectionLabels, splitAtMatch } from "./sidebar-sections.ts";

test("a search snippet is split around the words searched for", () => {
  assert.deepEqual(splitAtMatch("…words. The BSP rate is 6.5%…", "bsp rate"), ["…words. The ", "BSP rate", " is 6.5%…"]);
  assert.deepEqual(splitAtMatch("no such words", "bsp"), ["no such words", "", ""]);
});

const now = new Date(2026, 10, 12, 15, 0).getTime(); // a Thursday afternoon
const at = (days, hour = 10) => new Date(2026, 10, 12 - days, hour, 0).getTime();

test("chats fall into the right section", () => {
  assert.equal(sectionFor({ updatedMs: at(0) }, now), "Today");
  assert.equal(sectionFor({ updatedMs: at(1, 23) }, now), "Yesterday");
  assert.equal(sectionFor({ updatedMs: at(6) }, now), "This week");
  assert.equal(sectionFor({ updatedMs: at(7) }, now), "Older");
  assert.equal(sectionFor({ updatedMs: at(30), pinned: true }, now), "Pinned");
});

test("a label shows where the section changes, once each", () => {
  const chats = [
    { updatedMs: at(9), pinned: true },
    { updatedMs: at(0) },
    { updatedMs: at(0, 8) },
    { updatedMs: at(1) },
    { updatedMs: at(20) }
  ];
  assert.deepEqual(sectionLabels(chats, now), ["Pinned", "Today", null, "Yesterday", "Older"]);
});

test("one section only: no labels at all", () => {
  assert.deepEqual(sectionLabels([{ updatedMs: at(0) }, { updatedMs: at(0, 9) }], now), [null, null]);
  assert.deepEqual(sectionLabels([], now), []);
});

test("an out-of-order chat never repeats a label", () => {
  const chats = [{ updatedMs: at(0) }, { updatedMs: at(10) }, { updatedMs: at(0, 7) }];
  assert.deepEqual(sectionLabels(chats, now), ["Today", "Older", null]);
});

import { timeLabel, chatLook, chatSticker, stampLabel } from "./sidebar-sections.ts";

test("time labels read naturally for each section", () => {
  assert.equal(timeLabel(now - 20_000, now), "Just now");
  assert.match(timeLabel(new Date(2026, 10, 12, 14, 45).getTime(), now), /^2:45\sPM$/);
  assert.equal(timeLabel(at(1), now), "Yesterday");
  assert.equal(timeLabel(at(3), now), "Monday");
  assert.equal(timeLabel(at(20), now), "Oct 23");
  assert.equal(timeLabel(new Date(2025, 0, 5).getTime(), now), "Jan 5, 2025");
  assert.equal(timeLabel(0, now), "");
});

test("chat icons are guessed from the title", () => {
  assert.deepEqual(chatLook("Fix the GCash checkout button"), { icon: "bug", tone: "pink" });
  assert.deepEqual(chatLook("Sari-sari store app"), { icon: "zap", tone: "green" });
  assert.deepEqual(chatLook("Roblox obby with 10 levels"), { icon: "play", tone: "purple" });
  assert.deepEqual(chatLook("Landing page for the fiesta"), { icon: "globe", tone: "blue" });
  assert.deepEqual(chatLook("Find the cheapest flight to Cebu"), { icon: "globe", tone: "teal" });
  assert.deepEqual(chatLook("New chat"), { icon: "chatRound", tone: "orange" });
});

import { byGroup } from "./sidebar-sections.ts";

test("chats sort into their groups in group order; the rest stay loose", () => {
  const groups = [{ id: "g1", name: "School" }, { id: "g2", name: "Work" }, { id: "g3", name: "Empty" }];
  const chats = [
    { id: "a", group: "g2" },
    { id: "b" },
    { id: "c", group: "g1" },
    { id: "d", group: "gone" },
    { id: "e", group: "g2" }
  ];
  const sorted = byGroup(chats, groups);
  assert.deepEqual(
    sorted.groups.map((g) => [g.id, g.name, g.chats.map((c) => c.id)]),
    [["g1", "School", ["c"]], ["g2", "Work", ["a", "e"]], ["g3", "Empty", []]]
  );
  // A chat whose group was deleted elsewhere is not lost.
  assert.deepEqual(sorted.loose.map((c) => c.id), ["b", "d"]);
});

test("each chat wears a tool-call sticker picked from its title", () => {
  assert.equal(chatSticker("Fix the GCash checkout button"), "bug");
  assert.equal(chatSticker("Roblox obby with 10 levels"), "joystick");
  assert.equal(chatSticker("Landing page for the fiesta"), "globe");
  assert.equal(chatSticker("study latest updates"), "book");
  assert.equal(chatSticker("New chat"), "chat");
});

test("a chat's full stamp is the date and the time", () => {
  assert.equal(stampLabel(new Date(2026, 10, 27, 11, 51).getTime()), "11/27/2026 · 11:51 AM");
  assert.equal(stampLabel(new Date(2026, 0, 5, 21, 7).getTime()), "01/05/2026 · 9:07 PM");
  assert.equal(stampLabel(0), "");
});

test("a run's time reads m:ss, then h:mm:ss", () => {
  assert.equal(elapsedLabel(42_000), "0:42");
  assert.equal(elapsedLabel(12 * 60_000 + 5_000), "12:05");
  assert.equal(elapsedLabel(3_729_000), "1:02:09");
  assert.equal(elapsedLabel(-500), "0:00");
});
