// Loaded by the runtime for our runs, never by the terminal itself.
//
// It registers the account's gateways - the models the picker shows - inside
// the runtime's own process, so the engine can serve the model the user picked
// even on a PC whose runtime has never heard of that gateway. Nothing is
// written to anyone's config: the model list arrives in a temporary file named
// by the environment, and the account key stays in the environment too, never
// in a file. Their own pi setup is untouched - this lives and dies with our
// process.

import { readFileSync } from "node:fs";

// A config value is read as `$VAR`, `!command` or plain text; this one is plain.
function literal(value) {
  return value.replace(/\$/g, "$$$$").replace(/^!/, "$$!");
}

export default function (pi) {
  // The key and this PC's id are taken as values, then dropped from the
  // environment: every command the engine runs inherits it, and none of them
  // needs the account key.
  const key = process.env.HORMACHUELOS_ENGINE_KEY;
  const device = process.env.HORMACHUELOS_ENGINE_DEVICE;
  delete process.env.HORMACHUELOS_ENGINE_KEY;
  delete process.env.HORMACHUELOS_ENGINE_DEVICE;
  const file = process.env.HORMACHUELOS_ENGINE_PROVIDERS;
  if (!file) return;
  let providers = [];
  try {
    providers = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return;
  }
  if (!Array.isArray(providers)) return;

  for (const provider of providers) {
    if (!provider?.id || !provider.baseUrl || !Array.isArray(provider.models)) continue;
    const config = {
      name: provider.name ?? "HORMACHUELOS",
      baseUrl: provider.baseUrl,
      api: provider.api ?? "openai-completions",
      models: provider.models
    };
    if (provider.compat) config.compat = provider.compat;
    if (key) config.apiKey = literal(key);
    const headers = {};
    if (provider.headers) {
      for (const [k, v] of Object.entries(provider.headers)) {
        headers[k] = literal(v);
      }
    }
    // This PC's hashed id, for the house gateway's free Haiku time only.
    if (provider.id === "hormachuelos" && device) {
      headers["x-horma-device"] = literal(device);
    }
    if (Object.keys(headers).length > 0) config.headers = headers;
    pi.registerProvider(provider.id, config);
  }
}
