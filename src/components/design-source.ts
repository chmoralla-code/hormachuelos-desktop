/** What friendlyName reads from an element (a DOM Element fits). */
export interface NameableElement {
  tagName: string;
  getAttribute(name: string): string | null;
  textContent: string | null;
  childElementCount: number;
}

/**
 * A plain-language name for a picked element, for people who do not read
 * code: "“Order now” button", "Search bar", "Main heading", "Navigation bar".
 * Its words come from the label, placeholder, alt text or visible text.
 * Mirrored in pane.rs (DESIGN_FN friendlyName) for pages in the browser view.
 */
export function friendlyName(el: NameableElement): string {
  const tag = el.tagName.toLowerCase();
  const attr = (name: string) => (el.getAttribute(name) ?? "").toLowerCase();
  const role = attr("role");
  const cls = attr("class");
  const hints = `${attr("type")} ${attr("placeholder")} ${attr("name")} ${attr("id")} ${cls} ${role}`;
  let kind: string;
  if (/search/.test(hints) && /^(input|form|div|label)$/.test(tag)) kind = "search bar";
  else if (tag === "button" || role === "button" || (tag === "a" && /\b(btn|button|cta)\b/.test(cls))) kind = "button";
  else if (tag === "a") kind = "link";
  else if (tag === "h1") kind = "main heading";
  else if (/^h[2-6]$/.test(tag)) kind = "heading";
  else if (tag === "img" || tag === "picture") kind = "image";
  else if (tag === "svg" || tag === "i") kind = "icon";
  else if (tag === "video") kind = "video";
  else if (tag === "input" || tag === "textarea" || tag === "select") kind = "field";
  else if (tag === "nav" || role === "navigation") kind = "navigation bar";
  else if (tag === "header") kind = "header";
  else if (tag === "footer") kind = "footer";
  else if (tag === "form") kind = "form";
  else if (tag === "ul" || tag === "ol") kind = "list";
  else if (tag === "li") kind = "list item";
  else if (tag === "table") kind = "table";
  else if (tag === "p" || tag === "label") kind = "text";
  else if (/^(section|article|main|aside)$/.test(tag)) kind = "section";
  else kind = el.childElementCount > 1 ? "section" : "text";
  // Containers are named by what they are; small things by their own words.
  const container = /^(section|navigation bar|header|footer|list|table|form|search bar)$/.test(kind);
  const words = (
    el.getAttribute("aria-label") ||
    el.getAttribute("placeholder") ||
    el.getAttribute("alt") ||
    el.getAttribute("title") ||
    el.textContent ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  const label = kind.charAt(0).toUpperCase() + kind.slice(1);
  if (container || !words) return label;
  const short = words.length > 28 ? `${words.slice(0, 26).trimEnd()}…` : words;
  return `“${short}” ${kind}`;
}

/** What this needs from a design pick (ipc.ts DesignSnapshot). */
interface Sourced {
  source?: string;
}

/**
 * The request plus where the picked elements live in the code, so the AI opens
 * the right file instead of searching for it: "Where: src/components/SearchBar.tsx:42".
 * Several picks are numbered like their marks; picks with no known source are skipped.
 */
export function withSources(text: string, picks: Sourced[]): string {
  const found = picks
    .map((pick, index) => ({ at: (pick.source ?? "").trim().slice(0, 160), index }))
    .filter((pick) => pick.at);
  if (found.length === 0) return text;
  const where =
    picks.length === 1 ? found[0].at : found.map((pick) => `#${pick.index + 1} ${pick.at}`).join(", ");
  return `${text}\n\nWhere: ${where}`;
}
