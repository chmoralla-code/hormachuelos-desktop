// One web search for HORMACHUELOS, printed as JSON on stdout.
//
//   node search.mjs <package-dir> <max-results> <query...>
//
// The search runs the installed web-access package's own provider code - the
// same code the engine runs - directly: no browser, no local server, no
// delegated agent, no model call. DuckDuckGo needs no account, and the
// package's zero-config Exa search is the fallback when it is unreachable.
//
// The process ends by itself. Calling process.exit() here can abort Node on
// Windows while the network layer is still tearing down (a libuv handle
// assertion), and that used to kill runs whose JSON was already on stdout.
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

register("./ts-loader.mjs", import.meta.url);

const [, , packageDir = "", maxRaw = "5", ...words] = process.argv;
const query = words.join(" ").trim();
const max = Math.max(1, Math.min(Number.parseInt(maxRaw, 10) || 5, 10));

const emit = (payload) => {
  process.stdout.write(JSON.stringify(payload));
};

const packageUrl = packageDir ? pathToFileURL(packageDir).href : "";
const condense = (value) =>
  String(value ?? "")
    .split(packageDir).join("")
    .split(packageUrl).join("")
    .replace(/[A-Za-z]:\\[^\s"']+/g, "")
    .replace(/file:\/\/\/[^\s"']+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);

if (!packageDir || !query) {
  emit({ ok: false, error: "the search runner needs a package directory and a query" });
  process.exitCode = 2;
} else {
  const load = (file) => import(pathToFileURL(join(packageDir, file)).href);

  const failures = [];
  let response = null;
  try {
    const duckduckgo = await load("duckduckgo.ts");
    response = await duckduckgo.searchWithDuckDuckGo(query, { numResults: max });
  } catch (error) {
    failures.push(condense(error?.message ?? error));
  }
  if (!response) {
    try {
      const exa = await load("exa.ts");
      if (exa.isExaAvailable()) {
        response = await exa.searchWithExa(query, { numResults: max });
      }
    } catch (error) {
      failures.push(condense(error?.message ?? error));
    }
  }

  const results = Array.isArray(response?.results) ? response.results : [];
  if (results.length === 0) {
    emit({ ok: false, error: failures.join("; ") || "no results" });
  } else {
    emit({
      ok: true,
      query,
      results: results.slice(0, max).map((item) => ({
        title: String(item?.title ?? "").replace(/\s+/g, " ").trim(),
        url: String(item?.url ?? "").trim(),
        snippet: String(item?.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, 400)
      }))
    });
  }
}
