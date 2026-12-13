
export interface BackupSettings {
  theme?: "light" | "gray" | "dark";
  /** "#rrggbb", or null for the stock look. */
  themeColor?: string | null;
  motion?: boolean;
  toolIcons?: boolean;
  voice?: boolean;
  diagrams?: boolean;
  notifyQuestions?: boolean;
  notifyDone?: boolean;
  replyLength?: "short" | "medium" | "long";
  /** The chat's reading zoom, 0.6 to 2 (zoom.ts). */
  chatZoom?: number;
}

const KIND = "hormachuelos-settings";

export function makeBackup(settings: BackupSettings, savedAt: string): string {
  return JSON.stringify({ kind: KIND, version: 1, savedAt, settings }, null, 2) + "\n";
}

export function readBackup(text: string): BackupSettings {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error("That file is not a HORMACHUELOS settings backup.");
  }
  const from = (file as { kind?: unknown; settings?: unknown } | null) ?? {};
  if (from.kind !== KIND || typeof from.settings !== "object" || from.settings === null) {
    throw new Error("That file is not a HORMACHUELOS settings backup.");
  }
  const raw = from.settings as Record<string, unknown>;
  const out: BackupSettings = {};
  const oneOf = <T extends string>(value: unknown, choices: readonly T[]): T | undefined =>
    choices.find((choice) => choice === value);
  out.theme = oneOf(raw["theme"], ["light", "gray", "dark"] as const);
  out.replyLength = oneOf(raw["replyLength"], ["short", "medium", "long"] as const);
  for (const key of ["motion", "toolIcons", "voice", "diagrams", "notifyQuestions", "notifyDone"] as const) {
    if (typeof raw[key] === "boolean") out[key] = raw[key];
  }
  const color = raw["themeColor"];
  if (color === null || (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color))) out.themeColor = color;
  const zoom = raw["chatZoom"];
  if (typeof zoom === "number" && zoom >= 0.6 && zoom <= 2) out.chatZoom = zoom;
  for (const key of Object.keys(out) as Array<keyof BackupSettings>) if (out[key] === undefined) delete out[key];
  return out;
}
