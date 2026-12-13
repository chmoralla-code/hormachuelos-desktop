// Chuelo state. One JSON file under the user's home so reinstalling the
// package never loses the endpoint, the key, or the chosen house name.

import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = join(homedir(), ".chuelo");
export const CONFIG_PATH = join(DIR, "config.json");

export const DEFAULT_BASE_URL = "https://api.commandcode.ai/provider/v1";
export const DEFAULT_MODEL = "house/default";
const PERMISSION_MODES = ["ask", "auto", "full"];

function defaults() {
  return {
    version: 1,
    provider: {
      baseURL: DEFAULT_BASE_URL,
      apiKey: "",
      model: DEFAULT_MODEL,
      // Some gateways reject `stream_options`; turn it off there.
      streamUsage: true
    },
    // Which shelf entry a bare `chuelo` starts with.
    house: "core",
    // ask | auto | full
    permissions: "ask",
    maxSteps: 24,
    // Shown in the footer after each reply. Turn off with --quiet.
    discloseBackend: true
  };
}

function readEnv(name) {
  const value = process.env[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export function loadConfig() {
  const config = defaults();
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    if (raw && typeof raw === "object") {
      if (raw.provider && typeof raw.provider === "object") {
        config.provider.baseURL = raw.provider.baseURL || config.provider.baseURL;
        config.provider.apiKey = raw.provider.apiKey || "";
        config.provider.model = raw.provider.model || config.provider.model;
        config.provider.streamUsage = raw.provider.streamUsage !== false;
      }
      if (typeof raw.house === "string") config.house = raw.house;
      if (PERMISSION_MODES.includes(raw.permissions)) config.permissions = raw.permissions;
      if (Number.isFinite(raw.maxSteps) && raw.maxSteps > 0) config.maxSteps = Math.floor(raw.maxSteps);
      if (typeof raw.discloseBackend === "boolean") config.discloseBackend = raw.discloseBackend;
    }
  } catch {
    /* First run. */
  }

  // Environment always wins, so CI and one-off shells never rewrite the file.
  config.provider.baseURL = readEnv("CHUELO_BASE_URL") ?? config.provider.baseURL;
  config.provider.apiKey = readEnv("CHUELO_API_KEY") ?? config.provider.apiKey;
  config.provider.model = readEnv("CHUELO_MODEL") ?? config.provider.model;
  const mode = readEnv("CHUELO_MODE");
  if (mode && PERMISSION_MODES.includes(mode)) config.permissions = mode;
  else if (mode) {
    // A typo must never widen permissions: fall back to the strictest level.
    console.warn(`CHUELO_MODE=${JSON.stringify(mode)} is not ask, auto or full - using ask.`);
    config.permissions = "ask";
  }
  if (readEnv("CHUELO_HOUSE")) config.house = readEnv("CHUELO_HOUSE");
  return config;
}

export function saveConfig(config) {
  const out = {
    version: 1,
    provider: {
      baseURL: config.provider.baseURL,
      apiKey: config.provider.apiKey,
      model: config.provider.model,
      streamUsage: config.provider.streamUsage !== false
    },
    house: config.house,
    permissions: config.permissions,
    maxSteps: config.maxSteps,
    discloseBackend: config.discloseBackend !== false
  };
  mkdirSync(DIR, { recursive: true });
  writeFileSync(CONFIG_PATH, `${JSON.stringify(out, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(CONFIG_PATH, 0o600);
  } catch {
    /* Windows ignores the POSIX bit; the file still lives under the user's home. */
  }
}

export function maskKey(key) {
  if (!key) return "(none)";
  if (key.length <= 8) return "*".repeat(key.length);
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

export function configDir() {
  return DIR;
}
