// node chrome-extension/keys.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { keyEvents, splitShortcut, typingEvents } from "./keys.js";

const brief = (events) => events.map((e) => `${e.type}:${e.key}:${e.modifiers}${e.text ? `:${JSON.stringify(e.text)}` : ""}`);

test("one key is pressed as before", () => {
  assert.deepEqual(brief(keyEvents("Enter")), ['keyDown:Enter:0:"\\r"', "keyUp:Enter:0"]);
  assert.deepEqual(brief(keyEvents("w")), ['keyDown:w:0:"w"', "keyUp:w:0"]);
});

test("a shortcut holds its modifiers around the key and types nothing", () => {
  assert.deepEqual(brief(keyEvents("Control+A")), [
    "rawKeyDown:Control:2",
    "rawKeyDown:a:2",
    "keyUp:a:2",
    "keyUp:Control:0",
  ]);
  const [, press] = keyEvents("ctrl+c");
  assert.equal(press.code, "KeyC");
  assert.equal(press.windowsVirtualKeyCode, 67);
});

test("modifiers stack in order and lift in reverse", () => {
  assert.deepEqual(brief(keyEvents("Ctrl+Shift+T")), [
    "rawKeyDown:Control:2",
    "rawKeyDown:Shift:10",
    "rawKeyDown:T:10",
    "keyUp:T:10",
    "keyUp:Shift:2",
    "keyUp:Control:0",
  ]);
});

test("Shift alone still types, so Shift+Enter makes a new line", () => {
  assert.deepEqual(brief(keyEvents("Shift+Enter")), [
    "rawKeyDown:Shift:8",
    'keyDown:Enter:8:"\\r"',
    "keyUp:Enter:8",
    "keyUp:Shift:0",
  ]);
  assert.deepEqual(splitShortcut("Shift+Tab"), { bits: 8, key: "Tab" });
});

test("plus is a key too, and a name that is no shortcut stays whole", () => {
  assert.deepEqual(splitShortcut("+"), { bits: 0, key: "+" });
  assert.deepEqual(splitShortcut("Control++"), { bits: 2, key: "+" });
  assert.deepEqual(splitShortcut("Alt+ArrowLeft"), { bits: 1, key: "ArrowLeft" });
  assert.deepEqual(splitShortcut("Fn+F5"), { bits: 0, key: "Fn+F5" });
});

const pressOf = (combo) => keyEvents(combo).find((e) => e.type !== "keyUp" && e.key !== "Shift" && e.key !== "Control");

test("punctuation is its own key, never the navigation key that shares its character code", () => {
  // "." is character 46, which as a virtual key is Delete; "'" is 39, ArrowRight; "$" is 36, Home.
  const keys = { ".": [190, "Period"], ",": [188, "Comma"], "'": [222, "Quote"], "-": [189, "Minus"], "/": [191, "Slash"], ";": [186, "Semicolon"], "=": [187, "Equal"], "[": [219, "BracketLeft"], "]": [221, "BracketRight"], "\\": [220, "Backslash"], "`": [192, "Backquote"] };
  for (const [char, [vk, code]] of Object.entries(keys)) {
    const press = pressOf(char);
    assert.equal(press.windowsVirtualKeyCode, vk, char);
    assert.equal(press.code, code, char);
    assert.equal(press.text, char);
  }
  // Shifted characters sit on the key they are printed on.
  const shifted = { "!": [49, "Digit1"], "#": [51, "Digit3"], $: [52, "Digit4"], "%": [53, "Digit5"], "&": [55, "Digit7"], "(": [57, "Digit9"], ")": [48, "Digit0"], '"': [222, "Quote"], "?": [191, "Slash"], ":": [186, "Semicolon"], _: [189, "Minus"], "*": [56, "Digit8"] };
  for (const [char, [vk, code]] of Object.entries(shifted)) {
    const press = pressOf(char);
    assert.equal(press.windowsVirtualKeyCode, vk, char);
    assert.equal(press.code, code, char);
    assert.equal(press.key, char);
    assert.equal(press.text, char);
  }
});

test("a character with no key of its own is typed without borrowing another key's code", () => {
  for (const char of ["é", "ñ", "日", "€"]) {
    const press = pressOf(char);
    assert.equal(press.windowsVirtualKeyCode, 0, char);
    assert.equal(press.text, char);
  }
});

test("the navigation and function keys are real keys", () => {
  const keys = { Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45, F1: 112, F2: 113, F5: 116, F12: 123 };
  for (const [name, vk] of Object.entries(keys)) {
    const press = pressOf(name);
    assert.equal(press.windowsVirtualKeyCode, vk, name);
    assert.equal(press.key, name);
    assert.equal(press.code, name);
    assert.equal(press.type, "rawKeyDown");
  }
  assert.equal(pressOf("Control+Home").windowsVirtualKeyCode, 36);
});

test("a key named another way is still that key", () => {
  const same = { enter: "Enter", ENTER: "Enter", Return: "Enter", Esc: "Escape", escape: "Escape", Del: "Delete", tab: "Tab", Up: "ArrowUp", down: "ArrowDown", Left: "ArrowLeft", right: "ArrowRight", PgUp: "PageUp", pagedown: "PageDown", PgDn: "PageDown", backspace: "Backspace", home: "Home", f5: "F5", Spacebar: " ", space: " " };
  for (const [said, key] of Object.entries(same)) assert.equal(pressOf(said).key, key, said);
  assert.equal(pressOf("ctrl+enter").key, "Enter");
  // One letter stays that letter: "f" is not a function key, and case is kept.
  assert.equal(pressOf("f").key, "f");
  assert.equal(pressOf("E").key, "E");
});

test("typed text is key presses the page can hear, one per character that has a key", () => {
  const [down, up] = typingEvents("a");
  assert.deepEqual([down.type, down.key, down.code, down.windowsVirtualKeyCode, down.text], ["keyDown", "a", "KeyA", 65, "a"]);
  assert.deepEqual([up.type, up.key], ["keyUp", "a"]);
  assert.equal(typingEvents(".")[0].windowsVirtualKeyCode, 190);
  assert.equal(typingEvents(" ")[0].code, "Space");
  assert.equal(typingEvents("Q")[0].text, "Q");
});

test("a character with no key, a new line and a tab are put in as text, not pressed", () => {
  // Enter would send a half-written chat message, and Tab would leave the field.
  for (const char of ["é", "日", "🙂", "\n", "\r", "\t"]) assert.equal(typingEvents(char), null, JSON.stringify(char));
});
