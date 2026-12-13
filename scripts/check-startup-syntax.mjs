// Fails the build when a script the window loads at startup uses syntax older
// Mac WebKit cannot parse. A parse error there stops every module, so the app
// opens to a blank white window (0.2.71 - 0.2.80 did this on macOS before 13.3
// over one regex lookbehind). Lazy chunks are skipped: a failure there only
// breaks the one feature that loads them.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = "dist";
const pages = ["index.html", "overlay.html"];
const unsupported = [{ name: "regex lookbehind (Safari 16.4+)", pattern: /\(\?<[=!]/ }];

const startup = new Set();
for (const page of pages) {
  const html = readFileSync(join(dist, page), "utf8");
  for (const match of html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)) startup.add(match[1]);
}

// Follow static imports, which load before the page runs.
const queue = [...startup];
while (queue.length) {
  const file = queue.pop();
  const code = readFileSync(join(dist, file), "utf8");
  for (const match of code.matchAll(/(?:^|[;}\n])\s*import\s*(?:[^"'()]*?from\s*)?["']\.\/([^"']+\.js)["']/g)) {
    const imported = `assets/${match[1]}`;
    if (!startup.has(imported)) {
      startup.add(imported);
      queue.push(imported);
    }
  }
}

const problems = [];
for (const file of startup) {
  const code = readFileSync(join(dist, file), "utf8");
  for (const { name, pattern } of unsupported) {
    const found = code.match(pattern);
    if (found) problems.push(`${file}: ${name} near "${code.slice(Math.max(0, found.index - 30), found.index + 30)}"`);
  }
}

if (problems.length) {
  console.error("Startup scripts use syntax older Macs cannot parse (blank window):");
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`startup syntax ok (${startup.size} scripts)`);
