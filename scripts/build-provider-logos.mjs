// Build the app's provider-logo module from the website's own SVG assets, so
// the marks are the same files and no path data is retyped by hand.
//
//   node scripts/build-provider-logos.mjs   (run from the repo root)
import { readFileSync, writeFileSync } from "node:fs";

// company (as HOUSE_ALIASES names it) -> the site asset that carries its mark.
// Anthropic's mark is inlined because the site had no file for it yet; the
// site file is written separately and must match this path.
const ANTHROPIC_PATH =
  "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z";

const SOURCES = [
  ["OpenAI", "openai.svg"],
  ["Zhipu AI", "zai.svg"],
  ["Xiaomi", "xiaomi.svg"],
  ["xAI", "xai.svg"],
  ["DeepSeek", "deepseek.svg"],
];

function pathsOf(svg) {
  const paths = [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
  if (!paths.length) throw new Error("no <path> found in the svg");
  return paths;
}

const entries = [];
for (const [company, file] of SOURCES) {
  const svg = readFileSync(`website/assets/providers/${file}`, "utf8");
  entries.push({ company, paths: pathsOf(svg) });
}
entries.push({ company: "Anthropic", paths: [ANTHROPIC_PATH] });

// Emit a compact module: one line per path keeps it readable and diffable.
let out = `/**
 * The maker's mark beside a model's name.
 *
 * Every house alias names the company that publishes it - the picker shows both,
 * and an identity question answers with both (see \`secrecy::identity_note\`) - so
 * the row wears that company's own mark. The paths are taken from the site's
 * assets (website/assets/providers/*.svg), which are the same marks the landing
 * page shows; keeping one source keeps the two surfaces from drifting.
 *
 * Marks are drawn in \`currentColor\` so a row can tint them: the picker's
 * hover and active states recolour the name, and the mark follows it. Only
 * companies the shelf actually lists have a mark here; a maker without one
 * simply shows no logo, never a placeholder.
 */

/** A mark's geometry: the paths to draw in a 24x24 box. */
interface ProviderMark {
  viewBox: string;
  paths: string[];
}

const MARKS: Record<string, ProviderMark> = {
`;
for (const { company, paths } of entries) {
  out += `  ${JSON.stringify(company)}: {\n    viewBox: "0 0 24 24",\n    paths: [\n`;
  for (const p of paths) out += `      ${JSON.stringify(p)},\n`;
  out += `    ],\n  },\n`;
}
out += `};

/**
 * The SVG markup for a company's mark, or an empty string when the company has
 * none. Returned as markup rather than a data URL so the mark inherits the
 * row's colour and never costs a request.
 */
const SERVER_LOGOS = new Map<string, string>();

/** Adopt the dashboard's uploaded logos whole: a company absent goes back to its shipped mark. */
export function setServerProviderLogos(entries: { company: string; logo: string }[]) {
  SERVER_LOGOS.clear();
  for (const entry of entries) {
    const company = String(entry?.company ?? "").trim();
    const logo = String(entry?.logo ?? "");
    if (!company || !/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(logo)) continue;
    SERVER_LOGOS.set(company, logo);
  }
}

/**
 * The SVG markup for a company's mark, or an empty string when the company has
 * none. Returned as markup rather than a data URL so the mark inherits the
 * row's colour and never costs a request.
 */
export function providerMark(company: string | undefined | null): string {
  const name = company?.trim();
  if (!name) return "";
  const uploaded = SERVER_LOGOS.get(name);
  if (uploaded) {
    return \`<img class="provider-mark-img" src="\${uploaded}" alt="" aria-hidden="true" />\`;
  }
  const mark = MARKS[name];
  if (!mark) return "";
  const drawn = mark.paths.map((d) => \`<path d="\${d}"/>\`).join("");
  return \`<svg viewBox="\${mark.viewBox}" fill="currentColor" aria-hidden="true" focusable="false">\${drawn}</svg>\`;
}

/** Every company that has a mark - used by the tests and the catalog mirror. */
export const MARKED_COMPANIES: string[] = Object.keys(MARKS);
`;

writeFileSync("src/components/provider-logos.ts", out, "utf8");
console.log(`provider-logos.ts written: ${entries.length} companies`);
for (const e of entries) console.log(`  ${e.company.padEnd(10)} ${e.paths.length} path(s)`);
