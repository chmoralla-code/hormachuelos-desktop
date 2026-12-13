// Plan checklist parsing and validation tests: node --test src/components/chat-plan.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(specifier, context, nextResolve) {
        try {
          return await nextResolve(specifier, context);
        } catch (err) {
          if (specifier.startsWith("./") && !specifier.endsWith(".ts")) {
            return nextResolve(specifier + ".ts", context);
          }
          throw err;
        }
      }
    `)
);

const { planItemsFrom } = await import("./chat-plan.ts");

test("planItemsFrom normalizes string and object items and status aliases", () => {
  const parsed = planItemsFrom({
    items: [
      "Audit current styles",
      { step: "Update CSS tokens", status: "working" },
      { text: "Verify desktop app", status: "completed" },
      { text: "Skip legacy path", status: "cancelled" },
      { text: "Next up", status: "todo" },
      { text: "Waiting", status: "not-started" }
    ]
  });
  assert.deepEqual(parsed, [
    { text: "Audit current styles", status: "pending" },
    { text: "Update CSS tokens", status: "in_progress" },
    { text: "Verify desktop app", status: "done" },
    { text: "Skip legacy path", status: "skipped" },
    { text: "Next up", status: "pending" },
    { text: "Waiting", status: "pending" }
  ]);
});

test("planItemsFrom accepts JSON-encoded items arrays and clamps long descriptions", () => {
  const longText = "x".repeat(220);
  const parsed = planItemsFrom({
    items: JSON.stringify([{ text: `  ${longText}  `, status: "active" }])
  });
  assert.equal(parsed?.length, 1);
  assert.equal([...parsed[0].text].length, 200);
  assert.ok(parsed[0].text.endsWith("…"));
  assert.equal(parsed[0].status, "in_progress");
});

test("planItemsFrom rejects invalid, empty, or oversized plans", () => {
  assert.equal(planItemsFrom(null), null);
  assert.equal(planItemsFrom({ items: [] }), null);
  assert.equal(planItemsFrom({ items: "{not json" }), null);
  assert.equal(planItemsFrom({ items: [{ text: "Bad status", status: "unknown" }] }), null);
  assert.equal(planItemsFrom({ items: [{ text: "   ", status: "done" }] }), null);
  assert.equal(
    planItemsFrom({
      items: Array.from({ length: 21 }, (_, index) => `Step ${index + 1}`)
    }),
    null
  );
});
