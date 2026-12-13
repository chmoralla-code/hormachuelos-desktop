// Chat <-> CLI handoff text.
//   node --test src/components/handoff.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatHandoff, utf8Base64 } from "./handoff.ts";

test("a chat becomes headed Markdown turns", () => {
  const text = chatHandoff("Dark mode", "E:\\site", [
    { role: "user", text: "add dark mode" },
    { role: "system", text: "Usage limit reached" },
    { role: "assistant", text: "Done - toggled in Header.tsx." }
  ]);
  assert.equal(
    text,
    "# Dark mode\n\nProject: E:\\site\n\nHanded over from the HORMACHUELOS chat.\n\n" +
      "## You\n\nadd dark mode\n\n## HORMACHUELOS\n\nDone - toggled in Header.tsx.\n"
  );
});

test("a compacted chat starts from its summary", () => {
  const text = chatHandoff("", null, [
    { role: "system", text: "", compaction: { summary: "Built the login page." } },
    { role: "user", text: "now the signup page" }
  ]);
  assert.match(text, /^# Chat\n\nHanded over/);
  assert.match(text, /## Earlier in this chat \(summary\)\n\nBuilt the login page\.\n\n## You\n\nnow the signup page\n$/);
});

test("nothing to hand over gives an empty string", () => {
  assert.equal(chatHandoff("New chat", null, []), "");
  assert.equal(chatHandoff("New chat", null, [{ role: "system", text: "Log in to start" }, { role: "user", text: "  " }]), "");
});

test("base64 keeps every character, accents and emoji included", () => {
  const text = "Hola, ¿qué tal? 🍂 " + "x".repeat(70000);
  assert.equal(Buffer.from(utf8Base64(text), "base64").toString("utf8"), text);
});
