// What goes wrong on a page being tested: its console errors and its failed
// requests, as Chrome's debugger reports them. background.js turns the
// reporting on for a tab opened with `check`, and puts what is new on the page
// look of each step (`page.problems`).

/** How many problems one report lists; the rest are only counted. */
export const PROBLEMS_MAX = 30;
const TEXT_MAX = 300;
const URL_MAX = 200;

const firstLine = (text) => String(text || "").split("\n")[0].trim();

/** The user's own extensions (an ad blocker, a script of theirs) are not the site being tested. */
const fromExtension = (url) => /^chrome-extension:/i.test(String(url || ""));

function problem(kind, text, where) {
  const out = { kind, text: String(text || "").trim().slice(0, TEXT_MAX) };
  for (const [key, value] of Object.entries(where)) if (value) out[key] = value;
  return out;
}

/** "address:line", counting lines from 1 as the browser's console shows them. */
function place(url, line) {
  if (!url) return "";
  const address = String(url).slice(0, URL_MAX);
  return Number.isFinite(line) ? `${address}:${line + 1}` : address;
}

/**
 * The problem a debugger event reports, or null when it reports none: an
 * uncaught error, a console.error, a request that failed, or an error the
 * browser itself logged (a blocked script, a refused cross-origin request).
 */
export function problemFrom(method, params) {
  if (method === "Runtime.exceptionThrown") {
    const details = (params && params.exceptionDetails) || {};
    const frame = details.stackTrace?.callFrames?.[0];
    const url = details.url || frame?.url || "";
    if (fromExtension(url)) return null;
    const text = [details.text, firstLine(details.exception?.description)].filter(Boolean).join(" ");
    return problem("error", text, { at: place(url, details.lineNumber ?? frame?.lineNumber) });
  }
  if (method === "Runtime.consoleAPICalled") {
    if (!params || (params.type !== "error" && params.type !== "assert")) return null;
    const frame = params.stackTrace?.callFrames?.[0];
    if (fromExtension(frame?.url)) return null;
    const text = (params.args || [])
      .map((arg) => (arg.value !== undefined ? String(arg.value) : firstLine(arg.description) || arg.type))
      .join(" ");
    return problem("error", text, { at: place(frame?.url, frame?.lineNumber) });
  }
  if (method === "Log.entryAdded") {
    const entry = (params && params.entry) || {};
    if (entry.level !== "error" || fromExtension(entry.url)) return null;
    // The user's ad blocker stopping a request is their choice, not the site's fault.
    if (/ERR_BLOCKED_BY_CLIENT/.test(String(entry.text))) return null;
    return problem(entry.source === "network" ? "request" : "error", entry.text, {
      url: String(entry.url || "").slice(0, URL_MAX),
    });
  }
  return null;
}

/**
 * One tab's problems since the last report. The same problem again only counts
 * up, and past `max` different ones the rest are counted, not kept: a page
 * that throws on every frame must not flood the answer.
 */
export function problemLog(max = PROBLEMS_MAX) {
  let seen = new Map();
  let leftOut = 0;
  return {
    add(found) {
      const key = `${found.kind}\n${found.text}\n${found.url || found.at || ""}`;
      const known = seen.get(key);
      if (known) known.count = (known.count || 1) + 1;
      else if (seen.size < max) seen.set(key, { ...found });
      else leftOut += 1;
    },
    /** What is new, as it goes on the page look; null when nothing is. Starts the log again. */
    take() {
      if (!seen.size) return null;
      const report = { problems: [...seen.values()], ...(leftOut && { problemsLeftOut: leftOut }) };
      seen = new Map();
      leftOut = 0;
      return report;
    },
  };
}
