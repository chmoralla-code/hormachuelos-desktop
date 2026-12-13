// Run with: node --test chrome-extension/refs.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildElements, elementsSignature, findByText, newRefTable, nodeForRef, tableFor } from "./refs.js";

const ax = (backendDOMNodeId, role, name, extra = {}) => ({
  nodeId: String(backendDOMNodeId),
  backendDOMNodeId,
  role: { type: "role", value: role },
  name: { type: "computedString", value: name },
  ...extra,
});

const page = [
  ax(1, "RootWebArea", "Shop"),
  ax(2, "heading", "Cart", { properties: [{ name: "level", value: { type: "integer", value: 1 } }] }),
  ax(3, "StaticText", "Two items"),
  ax(4, "button", "  Place\n order  "),
  ax(5, "textbox", "Coupon", { value: { type: "string", value: "SAVE10" } }),
  ax(6, "checkbox", "Gift wrap", { properties: [{ name: "checked", value: { type: "tristate", value: "true" } }] }),
  ax(7, "link", "Help", { ignored: true }),
  ax(8, "button", "Remove", { properties: [{ name: "disabled", value: { type: "boolean", value: true } }] }),
  { nodeId: "x", role: { value: "button" }, name: { value: "no DOM node" } },
];

test("lists only interactive elements and headings, each with a ref", () => {
  const { elements, total } = buildElements(page, newRefTable("doc-1"));
  assert.equal(total, 5);
  assert.deepEqual(elements, [
    { ref: "e1", role: "heading", name: "Cart", level: 1 },
    { ref: "e2", role: "button", name: "Place order" },
    { ref: "e3", role: "textbox", name: "Coupon", value: "SAVE10" },
    { ref: "e4", role: "checkbox", name: "Gift wrap", checked: true },
    { ref: "e5", role: "button", name: "Remove", disabled: true },
  ]);
});

test("a ref maps back to its DOM node, and an unknown ref to nothing", () => {
  const table = newRefTable("doc-1");
  buildElements(page, table);
  assert.equal(nodeForRef(table, "e2"), 4);
  assert.equal(nodeForRef(table, " e3 "), 5);
  assert.equal(nodeForRef(table, "e99"), undefined);
  assert.equal(nodeForRef(table, ""), undefined);
  assert.equal(nodeForRef(undefined, "e1"), undefined);
});

test("refs stay the same across reads of the same document", () => {
  const table = tableFor(undefined, "doc-1");
  buildElements(page, table);
  // The page changed: a new button appeared before the old ones.
  const changed = [ax(9, "button", "Undo"), ...page];
  const again = tableFor(table, "doc-1");
  assert.equal(again, table);
  const { elements } = buildElements(changed, again);
  assert.equal(elements.find((e) => e.name === "Place order").ref, "e2");
  assert.equal(elements.find((e) => e.name === "Undo").ref, "e6");
});

test("a new document starts fresh, so an old ref never lands on another element", () => {
  const first = tableFor(undefined, "doc-1");
  buildElements(page, first);
  const next = tableFor(first, "doc-2");
  assert.notEqual(next, first);
  assert.equal(nodeForRef(next, "e2"), undefined);
  buildElements([ax(4, "link", "Home")], next);
  assert.equal(nodeForRef(next, "e1"), 4);
});

test("max caps the list but still counts everything", () => {
  const many = Array.from({ length: 30 }, (_, i) => ax(100 + i, "link", `Link ${i}`));
  const { elements, total } = buildElements(many, newRefTable(), 10);
  assert.equal(elements.length, 10);
  assert.equal(total, 30);
});

test("long names are cut", () => {
  const { elements } = buildElements([ax(1, "link", "x".repeat(300))], newRefTable());
  assert.equal(elements[0].name.length, 101);
});

test("text aims like the pane: exact before partial, clickable before plain, then the shortest", () => {
  const table = newRefTable("doc-1");
  const nodes = [
    ax(1, "RootWebArea", "Place order"),
    ax(2, "StaticText", "Place order now and save"),
    ax(3, "link", "Place order help"),
    ax(4, "StaticText", "Place order"),
    ax(5, "button", "  place\n ORDER "),
    ax(6, "button", "Place order", { ignored: true }),
  ];
  // An exact button wins over exact plain text, the page title and ignored nodes.
  assert.equal(nodeForRef(table, findByText(nodes, table, "Place Order")), 5);
  // With no exact clickable match, exact plain text still beats a partial link.
  assert.equal(nodeForRef(table, findByText(nodes.slice(0, 4), table, "place order")), 4);
  // Only partial matches: the clickable one first, then the shortest name.
  assert.equal(nodeForRef(table, findByText(nodes.slice(0, 3), table, "order")), 3);
  const plainOnly = [ax(7, "StaticText", "order history for you"), ax(8, "StaticText", "your order")];
  assert.equal(nodeForRef(table, findByText(plainOnly, table, "order")), 8);
});

test("text that is not on the page, or no text, finds nothing", () => {
  const table = newRefTable("doc-1");
  assert.equal(findByText(page, table, "Checkout"), null);
  assert.equal(findByText(page, table, "   "), null);
  // The page title alone is not text on the page.
  assert.equal(findByText(page, table, "Shop"), null);
});

test("a ref found by text is the same one a read lists", () => {
  const table = newRefTable("doc-1");
  const { elements } = buildElements(page, table);
  const listed = elements.find((e) => e.name === "Place order").ref;
  assert.equal(findByText(page, table, "place order"), listed);
});

test("a fingerprint changes with what the page offers, not with where focus is", () => {
  const base = [{ ref: "e1", role: "button", name: "Search" }, { ref: "e2", role: "textbox", name: "Query", value: "" }];
  const same = elementsSignature(base);
  assert.equal(elementsSignature(base.map((e) => ({ ...e }))), same);
  assert.equal(elementsSignature(base.map((e) => ({ ...e, focused: true }))), same, "focus is not a change");
  assert.notEqual(elementsSignature([...base, { ref: "e3", role: "link", name: "Result" }]), same, "a new element is");
  assert.notEqual(elementsSignature([base[0], { ...base[1], value: "bruno" }]), same, "a typed value is");
  assert.notEqual(elementsSignature([base[0], { ...base[1], disabled: true }]), same, "a disabled field is");
  assert.equal(elementsSignature(undefined), "");
});

test("lists disclosure triangles and toggle/selection states accurately", () => {
  const table = newRefTable("doc-faq");
  const faqNodes = [
    ax(10, "StaticText", "FAQ question"),
    ax(11, "DisclosureTriangle", "FAQ question", { properties: [{ name: "expanded", value: { type: "boolean", value: false } }] }),
    ax(12, "disclosureTriangle", "Alt summary", { properties: [{ name: "expanded", value: { type: "boolean", value: true } }] }),
    ax(13, "DisclosureTriangleGrouped", "Grouped summary", { properties: [{ name: "expanded", value: { type: "boolean", value: false } }] }),
    ax(14, "button", "Theme", { properties: [{ name: "pressed", value: { type: "tristate", value: "true" } }] }),
    ax(15, "button", "Mute", { properties: [{ name: "pressed", value: { type: "tristate", value: "false" } }] }),
    ax(16, "button", "Mix", { properties: [{ name: "pressed", value: { type: "tristate", value: "mixed" } }] }),
    ax(17, "tab", "Overview", { properties: [{ name: "selected", value: { type: "boolean", value: true } }] }),
    ax(18, "tab", "Pricing", { properties: [{ name: "selected", value: { type: "boolean", value: false } }] }),
  ];
  const { elements, total } = buildElements(faqNodes, table);
  assert.equal(total, 8);
  assert.deepEqual(elements, [
    { ref: "e1", role: "DisclosureTriangle", name: "FAQ question", expanded: false },
    { ref: "e2", role: "disclosureTriangle", name: "Alt summary", expanded: true },
    { ref: "e3", role: "DisclosureTriangleGrouped", name: "Grouped summary", expanded: false },
    { ref: "e4", role: "button", name: "Theme", pressed: true },
    { ref: "e5", role: "button", name: "Mute", pressed: false },
    { ref: "e6", role: "button", name: "Mix", pressed: "mixed" },
    { ref: "e7", role: "tab", name: "Overview", selected: true },
    { ref: "e8", role: "tab", name: "Pricing" },
  ]);
  assert.equal(findByText(faqNodes, table, "FAQ question"), "e1");
  const sig = elementsSignature(elements);
  assert.notEqual(
    elementsSignature(elements.map((e, i) => (i === 0 ? { ...e, expanded: true } : e))),
    sig,
    "expanded flip changes signature",
  );
  assert.notEqual(
    elementsSignature(elements.map((e, i) => (i === 3 ? { ...e, pressed: false } : e))),
    sig,
    "pressed flip changes signature",
  );
  assert.notEqual(
    elementsSignature(elements.map((e, i) => (i === 7 ? { ...e, selected: true } : e))),
    sig,
    "selected flip changes signature",
  );
});
