// Uploads the packed zip to the Chrome Web Store and submits it for review through the store's own
// API (v2, https://developer.chrome.com/docs/webstore/using-api): one command in place of the
// dashboard's upload clicks.
//
//   node chrome-extension/store/publish.mjs               pack, upload, submit for review
//   node chrome-extension/store/publish.mjs --upload-only pack and upload a draft; submit it by hand
//   node chrome-extension/store/publish.mjs --dry-run     check the setup and the zip, call nothing
//
// Reads from the environment (see README.md, "Releasing updates"): CWS_PUBLISHER_ID, CWS_CLIENT_ID,
// CWS_CLIENT_SECRET and CWS_REFRESH_TOKEN. Review still happens, as for any upload; Chrome installs
// the approved version on users' machines by itself, within hours.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** The listing's id: the store gave it when the first draft was uploaded. */
export const ITEM_ID = "diamkehnddfpdnoanahhhffojpjobipg";
export const API = "https://chromewebstore.googleapis.com";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REQUIRED = ["CWS_PUBLISHER_ID", "CWS_CLIENT_ID", "CWS_CLIENT_SECRET", "CWS_REFRESH_TOKEN"];

/** The three calls, for one publisher's item. */
export function urls(publisherId, itemId = ITEM_ID, base = API) {
  const item = `publishers/${publisherId}/items/${itemId}`;
  return {
    upload: `${base}/upload/v2/${item}:upload`,
    status: `${base}/v2/${item}:fetchStatus`,
    publish: `${base}/v2/${item}:publish`,
  };
}

export function parseArgs(argv) {
  return { uploadOnly: argv.includes("--upload-only"), dryRun: argv.includes("--dry-run") };
}

async function json(reply, what) {
  const text = await reply.text();
  if (!reply.ok) throw new Error(`${what} failed (HTTP ${reply.status}): ${text.slice(0, 600)}`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${what}: the store's answer was not JSON: ${text.slice(0, 200)}`);
  }
}

/**
 * Upload `zip` (a Buffer) and, unless `uploadOnly`, submit it for review. `fetchImpl`, `log` and
 * `wait` are there so a test can stand in for the network and the clock.
 */
export async function release({
  env,
  flags = {},
  zip,
  zipName = "the zip",
  fetchImpl = fetch,
  log = console.log,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length) {
    throw new Error(`Set ${missing.join(", ")} first (chrome-extension/store/README.md, "Releasing updates").`);
  }
  const where = urls(env.CWS_PUBLISHER_ID, env.CWS_ITEM_ID || ITEM_ID, env.CWS_API_BASE || API);
  if (flags.dryRun) {
    log(`Dry run: ${zipName}, ${zip.length} bytes. Would upload to ${where.upload}`);
    log(flags.uploadOnly ? "and stop at the draft." : `then submit with ${where.publish}`);
    return { dryRun: true, where };
  }

  const tokenReply = await fetchImpl(env.CWS_TOKEN_URL || TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.CWS_CLIENT_ID,
      client_secret: env.CWS_CLIENT_SECRET,
      refresh_token: env.CWS_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  const token = await json(tokenReply, "Getting an access token");
  if (!token.access_token) throw new Error("Getting an access token: the answer held no access_token.");
  const auth = { authorization: `Bearer ${token.access_token}` };

  const upload = await json(await fetchImpl(where.upload, { method: "POST", headers: auth, body: zip }), "Uploading the zip");
  log(`Uploaded ${zipName}: ${upload.uploadState || "no state"}${upload.crxVersion ? `, version ${upload.crxVersion}` : ""}.`);
  let state = upload.uploadState;
  // A large package is processed after the upload call returns: ask until it is done.
  for (let tries = 0; /IN_PROGRESS/.test(state || "") && tries < 40; tries += 1) {
    await wait(3000);
    const status = await json(await fetchImpl(where.status, { headers: auth }), "Reading the upload state");
    state = status.lastAsyncUploadState || status.uploadState || state;
  }
  if (/IN_PROGRESS/.test(state || "")) throw new Error("The store is still processing the upload; check the dashboard before publishing.");
  if (/FAIL|NOT_FOUND/.test(state || "")) {
    throw new Error(`The store rejected the upload (${state}). Is the version in manifest.json higher than the last one?`);
  }
  if (flags.uploadOnly) {
    log("Draft uploaded. Submit it for review from the dashboard when you are ready.");
    return { uploaded: true, state };
  }

  const published = await json(
    await fetchImpl(where.publish, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" }),
    "Submitting for review",
  );
  log(`Submitted for review${published.state ? ` (${published.state})` : ""}.`);
  if (published.warningInfo) log(`Warnings: ${JSON.stringify(published.warningInfo)}`);
  return { uploaded: true, published };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const pack = spawnSync(process.execPath, [join(here, "pack.mjs")], { encoding: "utf8" });
  if (pack.status !== 0) {
    console.error(pack.stderr || pack.stdout || "pack.mjs failed");
    process.exit(1);
  }
  const version = JSON.parse(readFileSync(join(here, "..", "manifest.json"), "utf8")).version;
  const zipName = `hormachuelos-chrome-${version}.zip`;
  const zipPath = join(here, "dist", zipName);
  if (!existsSync(zipPath)) {
    console.error(`${zipPath} is missing after packing.`);
    process.exit(1);
  }
  try {
    await release({ env: process.env, flags, zip: readFileSync(zipPath), zipName });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
