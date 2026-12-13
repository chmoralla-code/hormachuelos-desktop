
import { DEFAULT_MODEL } from "./config.mjs";

export const HOUSE = [
  {
    id: "swift",
    name: "Chuelo Swift",
    rate: 0.5,
    effort: "low",
    temperature: 0.3,
    maxSteps: 16,
    thinking: false,
    blurb: "Quick answers, small edits, lookups.",
    backend: null
  },
  {
    id: "core",
    name: "Chuelo Core",
    rate: 1,
    effort: "medium",
    temperature: 0.2,
    maxSteps: 24,
    thinking: false,
    blurb: "The default: steady work across a whole task.",
    backend: null
  },
  {
    id: "pro",
    name: "Chuelo Pro",
    rate: 2,
    effort: "high",
    temperature: 0.2,
    maxSteps: 32,
    thinking: false,
    blurb: "Longer tasks, more tool calls, more care.",
    backend: null
  },
  {
    id: "reason",
    name: "Chuelo Reason",
    rate: 3,
    effort: "high",
    temperature: 0.1,
    maxSteps: 40,
    thinking: true,
    blurb: "Plans before acting; surfaces its reasoning.",
    backend: null
  },
  {
    id: "max",
    name: "Chuelo Max",
    rate: 5,
    effort: "high",
    temperature: 0.1,
    maxSteps: 60,
    thinking: true,
    blurb: "The most steps and the most allowance per token.",
    backend: null
  }
];

const BY_ID = new Map(HOUSE.map((entry) => [entry.id, entry]));

/** The model actually sent on the wire for a house entry. */
export function servedBy(entry, config) {
  return entry?.backend ?? config?.provider?.model ?? DEFAULT_MODEL;
}

function ephemeral(id, config) {
  return {
    id,
    name: id,
    rate: 1,
    effort: "medium",
    temperature: 0.2,
    maxSteps: config?.maxSteps ?? 24,
    thinking: false,
    blurb: "A model id passed on the command line.",
    backend: id,
    raw: true
  };
}

export function resolveHouse(name, config) {
  if (!name) return { ...BY_ID.get(config?.house ?? "core"), backend: servedBy(BY_ID.get(config?.house ?? "core"), config) };
  const key = String(name).trim();
  const lower = key.toLowerCase();
  if (BY_ID.has(lower)) {
    const entry = BY_ID.get(lower);
    return { ...entry, backend: servedBy(entry, config) };
  }
  const byName = HOUSE.find((entry) => entry.name.toLowerCase() === lower);
  if (byName) return { ...byName, backend: servedBy(byName, config) };
  // Anything else is treated as a literal model id, not silently mapped.
  return ephemeral(key, config);
}

export function houseTable(config) {
  return HOUSE.map((entry) => ({ ...entry, backend: servedBy(entry, config) }));
}

export function findHouse(name) {
  return BY_ID.get(String(name ?? "").toLowerCase());
}
