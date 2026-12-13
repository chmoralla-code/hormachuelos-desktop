// Key presses as DevTools Input.dispatchKeyEvent params: one key, or a shortcut
// such as Control+A, with its modifiers held down around it the way a person's
// fingers do.

const NAMED_KEYS = {
  Enter: ["Enter", 13, "\r"],
  Escape: ["Escape", 27],
  Tab: ["Tab", 9],
  Backspace: ["Backspace", 8],
  Delete: ["Delete", 46],
  Insert: ["Insert", 45],
  ArrowUp: ["ArrowUp", 38],
  ArrowDown: ["ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowRight: ["ArrowRight", 39],
  Home: ["Home", 36],
  End: ["End", 35],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
};
for (let n = 1; n <= 12; n++) NAMED_KEYS[`F${n}`] = [`F${n}`, 111 + n];

/** Other things a key gets called, lower case. */
const ALIASES = {
  return: "Enter", esc: "Escape", del: "Delete", ins: "Insert", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft",
  right: "ArrowRight", pgup: "PageUp", pgdn: "PageDown", pagedn: "PageDown", space: "Space", spacebar: "Space",
};
const NAMES_BY_LOWER = Object.fromEntries(Object.keys(NAMED_KEYS).map((name) => [name.toLowerCase(), name]));

/**
 * The key each printed character sits on (a US keyboard): [virtual key, code].
 * A character's own code is not its key: "." is 46, which is Delete's virtual
 * key, "'" is ArrowRight's and "$" is Home's, so a pressed full stop deleted
 * the next letter.
 */
const CHARACTER_KEYS = {};
for (const [code, vk, plain, shifted] of [
  ["Semicolon", 186, ";", ":"], ["Equal", 187, "=", "+"], ["Comma", 188, ",", "<"], ["Minus", 189, "-", "_"],
  ["Period", 190, ".", ">"], ["Slash", 191, "/", "?"], ["Backquote", 192, "`", "~"], ["BracketLeft", 219, "[", "{"],
  ["Backslash", 220, "\\", "|"], ["BracketRight", 221, "]", "}"], ["Quote", 222, "'", '"'],
]) {
  CHARACTER_KEYS[plain] = CHARACTER_KEYS[shifted] = [vk, code];
}
[...")!@#$%^&*("].forEach((char, digit) => (CHARACTER_KEYS[char] = [48 + digit, `Digit${digit}`]));

/** DevTools modifier bits: Alt 1, Control 2, Meta 4, Shift 8. */
const MODIFIERS = [
  ["Alt", "AltLeft", 18, 1],
  ["Control", "ControlLeft", 17, 2],
  ["Meta", "MetaLeft", 91, 4],
  ["Shift", "ShiftLeft", 16, 8],
];
const MODIFIER_BITS = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, win: 4, windows: 4, super: 4, shift: 8 };
/** Held down, these make a key a command: it types nothing. */
const COMMAND_BITS = 1 | 2 | 4;

/** "Control+Shift+T" as modifier bits and the key. A lone or trailing "+" is the plus key itself. */
export function splitShortcut(combo) {
  const text = String(combo).trim();
  const plus = text.endsWith("++");
  const parts = (plus ? text.slice(0, -2) : text).split("+");
  const key = plus ? "+" : parts.pop();
  if (!key || !parts.length) return { bits: 0, key: text };
  let bits = 0;
  for (const part of parts) {
    const bit = MODIFIER_BITS[part.trim().toLowerCase()];
    // Not a modifier: the whole thing is one key name, as before shortcuts.
    if (!bit) return { bits: 0, key: text };
    bits |= bit;
  }
  return { bits, key };
}

/** DOM key, DOM code, virtual key and typed text for one named key or character. */
export function keyDescriptor(said) {
  // "enter", "Esc" and "PgDn" are keys too; one character is always itself ("f" is not F1).
  const lower = String(said).toLowerCase();
  const name = [...said].length > 1 ? ALIASES[lower] || NAMES_BY_LOWER[lower] || said : said;
  if (NAMED_KEYS[name]) {
    const [code, vk, text] = NAMED_KEYS[name];
    return { key: name, code, vk, text };
  }
  if (name === "Space" || name === " ") return { key: " ", code: "Space", vk: 32, text: " " };
  if ([...name].length === 1) {
    const upper = name.toUpperCase();
    if (/^[A-Z]$/.test(upper)) return { key: name, code: `Key${upper}`, vk: upper.charCodeAt(0), text: name };
    if (/^[0-9]$/.test(name)) return { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), text: name };
    // A character no key here prints (é, 日) is typed as itself, with no key's code borrowed.
    const [vk, code] = CHARACTER_KEYS[name] || [0, ""];
    return { key: name, code, vk, text: name };
  }
  return { key: name, code: name, vk: 0 };
}

/** Every key event one press of `combo` sends: its modifiers down, the key down and up, the modifiers up. */
export function keyEvents(combo) {
  const { bits, key } = splitShortcut(combo);
  const held = MODIFIERS.filter(([, , , bit]) => bits & bit);
  const events = [];
  let down = 0;
  for (const [name, code, vk, bit] of held) {
    down |= bit;
    events.push({ type: "rawKeyDown", key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: down });
  }
  // Under a modifier a letter's case comes from Shift alone: Control+A is "a", Control+Shift+A is "A".
  const letter = bits && /^[a-z]$/i.test(key) ? (bits & 8 ? key.toUpperCase() : key.toLowerCase()) : key;
  const press = keyDescriptor(letter);
  const common = { key: press.key, code: press.code, windowsVirtualKeyCode: press.vk, nativeVirtualKeyCode: press.vk, modifiers: bits };
  const text = bits & COMMAND_BITS ? "" : press.text;
  events.push(text ? { ...common, type: "keyDown", text } : { ...common, type: "rawKeyDown" });
  events.push({ ...common, type: "keyUp" });
  for (const [name, code, vk, bit] of held.reverse()) {
    down &= ~bit;
    events.push({ type: "keyUp", key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: down });
  }
  return events;
}

/**
 * The key down and up that type `char`, or null when it goes in as text
 * instead: a character no key here prints (é, 日, an emoji), and a new line or
 * a tab (pressed, Enter would send a half-written message and Tab would leave
 * the field).
 */
export function typingEvents(char) {
  const press = keyDescriptor(char);
  if ([...char].length !== 1 || !press.vk || !press.text) return null;
  const common = { key: press.key, code: press.code, windowsVirtualKeyCode: press.vk, nativeVirtualKeyCode: press.vk, modifiers: 0 };
  return [
    { ...common, type: "keyDown", text: press.text },
    { ...common, type: "keyUp" },
  ];
}
