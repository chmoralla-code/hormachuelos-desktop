
/** Roles worth listing: what can be clicked, typed into or chosen, plus headings for structure. */
const ROLES = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "listbox", "option",
  "checkbox", "radio", "switch", "slider", "spinbutton", "menuitem",
  "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "heading",
  "DisclosureTriangle", "disclosureTriangle", "DisclosureTriangleGrouped",
]);

const MAX_NAME = 100;

export function newRefTable(documentId = "") {
  return { documentId, next: 1, byNode: new Map(), byRef: new Map() };
}

/** The table for `documentId`: the same one while the document lives, a fresh one after it changes. */
export function tableFor(table, documentId) {
  return table && table.documentId === documentId ? table : newRefTable(documentId);
}

export function refFor(table, backendNodeId) {
  let ref = table.byNode.get(backendNodeId);
  if (!ref) {
    ref = `e${table.next++}`;
    table.byNode.set(backendNodeId, ref);
    table.byRef.set(ref, backendNodeId);
  }
  return ref;
}

export function nodeForRef(table, ref) {
  return table ? table.byRef.get(String(ref || "").trim()) : undefined;
}

function prop(node, name) {
  const found = (node.properties || []).find((p) => p.name === name);
  return found && found.value ? found.value.value : undefined;
}

function clean(text) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > MAX_NAME ? `${flat.slice(0, MAX_NAME)}…` : flat;
}

/** Roles whose name is not text the reader sees on the page, or that repeat a text node's own. */
const NOT_TEXT = new Set(["RootWebArea", "InlineTextBox"]);

function plain(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * The ref of what shows `text`, aimed the way the browser pane aims: a name
 * that is exactly the text before one that only holds it, something that can
 * be clicked before plain text, then the most specific (shortest) name, then
 * the first in the page. Case and spacing do not matter. Null when nothing
 * on the page shows it.
 */
export function findByText(nodes, table, text) {
  const wanted = plain(text);
  if (!wanted) return null;
  let best = null;
  for (const node of nodes || []) {
    const role = node.role && node.role.value;
    const id = node.backendDOMNodeId;
    if (node.ignored || !id || NOT_TEXT.has(role)) continue;
    const name = plain(node.name && node.name.value);
    const exact = name === wanted;
    if (!exact && !name.includes(wanted)) continue;
    const clickable = ROLES.has(role) && role !== "heading";
    const rank = [exact ? 0 : 1, clickable ? 0 : 1, name.length];
    if (!best || before(rank, best.rank)) best = { rank, id };
  }
  return best ? refFor(table, best.id) : null;
}

/** Whether rank `a` sorts strictly before rank `b`, field by field. */
function before(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/**
 * A fingerprint of a list of elements, to tell whether a step changed what the
 * page offers. Focus is left out: every click moves it.
 */
export function elementsSignature(elements) {
  return (elements || [])
    .map(
      (e) =>
        `${e.ref}|${e.role}|${e.name}|${e.value ?? ""}|${e.checked ?? ""}|${e.expanded ?? ""}|${e.pressed ?? ""}|${e.selected ? 1 : 0}|${e.disabled ? 1 : 0}`,
    )
    .join("\n");
}

/**
 * Turn `Accessibility.getFullAXTree` nodes into the elements the model sees.
 * Each element gets a stable ref from `table`; at most `max` are listed.
 */
export function buildElements(nodes, table, max = 150) {
  const elements = [];
  const seen = new Set();
  let total = 0;
  for (const node of nodes || []) {
    const role = node.role && node.role.value;
    const id = node.backendDOMNodeId;
    if (node.ignored || !id || !ROLES.has(role) || seen.has(id)) continue;
    seen.add(id);
    total += 1;
    if (elements.length >= max) continue;
    const element = { ref: refFor(table, id), role, name: clean(node.name && node.name.value) };
    const value = node.value && node.value.value;
    if (value !== undefined && value !== "") element.value = clean(value);
    const checked = prop(node, "checked");
    if (checked !== undefined && checked !== "false") element.checked = checked === "true" ? true : checked;
    const expanded = prop(node, "expanded");
    if (typeof expanded === "boolean") element.expanded = expanded;
    const pressed = prop(node, "pressed");
    if (pressed !== undefined && pressed !== "") {
      element.pressed = pressed === "true" || pressed === true ? true : pressed === "false" || pressed === false ? false : pressed;
    }
    const selected = prop(node, "selected");
    if (selected === true) element.selected = true;
    if (prop(node, "disabled")) element.disabled = true;
    if (prop(node, "focused")) element.focused = true;
    if (role === "heading" && prop(node, "level")) element.level = prop(node, "level");
    elements.push(element);
  }
  return { elements, total };
}
