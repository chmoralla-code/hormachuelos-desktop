// The "Where:" line a design request carries to the AI.
//   node --test src/components/design-source.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { withSources } from "./design-source.ts";

test("one pick with a known source adds its file", () => {
  assert.equal(
    withSources("make it rounded", [{ source: "src/components/SearchBar.tsx:42" }]),
    "make it rounded\n\nWhere: src/components/SearchBar.tsx:42"
  );
});

test("unknown sources leave the request exactly as typed", () => {
  assert.equal(withSources("fix this", [{}]), "fix this");
  assert.equal(withSources("fix this", [{ source: "  " }, { source: "" }]), "fix this");
});

test("several picks are numbered like their marks, skipping unknown ones", () => {
  assert.equal(
    withSources("match these", [{ source: "src/A.tsx:1" }, {}, { source: "React component <Footer>" }]),
    "match these\n\nWhere: #1 src/A.tsx:1, #3 React component <Footer>"
  );
});

import { friendlyName } from "./design-source.ts";

/** A tiny element stand-in: tag, attributes, text, child count. */
const el = (tagName, attrs = {}, textContent = "", childElementCount = 0) => ({
  tagName: tagName.toUpperCase(),
  getAttribute: (name) => (name in attrs ? attrs[name] : null),
  textContent,
  childElementCount
});

test("small things are named by their own words", () => {
  assert.equal(friendlyName(el("button", {}, "Order now")), "“Order now” button");
  assert.equal(friendlyName(el("a", { class: "btn btn-primary" }, " Sign  up ")), "“Sign up” button");
  assert.equal(friendlyName(el("a", {}, "Contact")), "“Contact” link");
  assert.equal(friendlyName(el("h1", {}, "Fresh taho every morning")), "“Fresh taho every morning” main heading");
  assert.equal(friendlyName(el("img", { alt: "Logo" })), "“Logo” image");
});

test("containers are named by what they are", () => {
  assert.equal(friendlyName(el("nav", {}, "Menu Order Contact", 3)), "Navigation bar");
  assert.equal(friendlyName(el("input", { type: "search", placeholder: "Search flavors" })), "Search bar");
  assert.equal(friendlyName(el("section", {}, "lots of text", 4)), "Section");
  assert.equal(friendlyName(el("div", {}, "a b c", 3)), "Section");
});

test("long words are shortened, empty ones fall back to the kind", () => {
  assert.equal(
    friendlyName(el("p", {}, "Silken tofu, arnibal and sago, delivered warm to your door")),
    "“Silken tofu, arnibal and s…” text"
  );
  assert.equal(friendlyName(el("h2")), "Heading");
  assert.equal(friendlyName(el("svg")), "Icon");
});
