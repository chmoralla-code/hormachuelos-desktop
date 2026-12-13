// Where the CLI keeps its own state: the session the browser approved for this
// PC, the model and reasoning level the user picked, and the usage ledger.
// Everything lives under the user's home, so reinstalling the CLI never loses
// any of it.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export const CLI_VERSION = packageJson.version;

/** The folder this copy was installed from; /update tells the user to reinstall from it. */
export const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");

const DIR = join(homedir(), ".hormachuelos", "cli");
export const CONFIG_PATH = join(DIR, "config.json");

function defaults() {
  return {
    version: 1,
    account: null,
    device: null,
    model: null,
    effort: null,
    sessionTokens: 0,
    sessionReplies: 0,
    usageLedger: []
  };
}

export function configFolder() {
  return DIR;
}

export function loadConfig() {
  const config = defaults();
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    if (raw && typeof raw === "object") {
      config.account = raw.account ?? null;
      config.device = raw.device ?? null;
      config.model = raw.model ?? null;
      config.effort = raw.effort ?? null;
      config.sessionTokens = Number(raw.sessionTokens) || 0;
      config.sessionReplies = Number(raw.sessionReplies) || 0;
      config.usageLedger = Array.isArray(raw.usageLedger) ? raw.usageLedger : [];
      // The models each connected key reached: own-key rows stay pickable offline.
      if (raw.connected && typeof raw.connected === "object") config.connected = raw.connected;
    }
  } catch {
    /* First run, or the file is gone: the defaults are the answer. */
  }
  return config;
}

/** Windows refuses a rename while a scanner holds the file; it clears quickly. */
export function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 4 || !["EPERM", "EACCES", "EBUSY"].includes(error?.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
}

export function saveConfig(config) {
  // Through a temp file and a rename: a crash mid-write leaves the old file
  // whole, never half of one, so the sign-in survives it.
  const temp = `${CONFIG_PATH}.${process.pid}.tmp`;
  try {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: "utf8",
      // Ignored on Windows, honoured where it exists: this file holds the
      // session handed to this PC. The rename carries it over an older file.
      mode: 0o600
    });
    renameWithRetry(temp, CONFIG_PATH);
    return true;
  } catch {
    try {
      rmSync(temp, { force: true });
    } catch {
      /* the temp file was never made */
    }
    return false;
  }
}
