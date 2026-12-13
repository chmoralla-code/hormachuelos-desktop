import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

/// Strip the TypeScript types so Node can run a `.ts` file straight from the
/// installed package. Node refuses to do that for files under `node_modules` -
/// which is exactly where the installed copy lives - so the hook does it here
/// instead.
export async function load(url, context, nextLoad) {
  const clean = url.split("?")[0].split("#")[0];
  if (clean.endsWith(".ts") || clean.endsWith(".mts")) {
    const source = await readFile(new URL(clean), "utf8");
    const stripped = stripTypeScriptTypes(source, { mode: "strip", sourceUrl: clean });
    return { format: "module", source: stripped, shortCircuit: true };
  }
  return nextLoad(url, context);
}
