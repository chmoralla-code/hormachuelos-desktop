// Rebuild vendor/supabase.js from the app's installed supabase-js:
//   node chrome-extension/vendor/make.mjs
// The UMD build sets `var supabase`; one export line makes it an ES module the
// worker can import (MV3 runs no code from outside the package).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const version = JSON.parse(readFileSync(`${root}node_modules/@supabase/supabase-js/package.json`, "utf8")).version;
const umd = readFileSync(`${root}node_modules/@supabase/supabase-js/dist/umd/supabase.js`, "utf8");
writeFileSync(
  new URL("./supabase.js", import.meta.url),
  `// supabase-js ${version} (dist/umd/supabase.js), unchanged, with one export line\n` +
    "// added at the end so the worker can import it as a module. Remade by\n" +
    "// chrome-extension/vendor/make.mjs.\n" +
    umd +
    "\nexport const createClient = supabase.createClient;\n",
);
console.log(`vendor/supabase.js from supabase-js ${version}`);
