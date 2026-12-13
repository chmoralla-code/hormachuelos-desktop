// Saved voice & microphone preferences (dictation-settings.ts): automatic
// cloud tier routing + automatic language detection across 100+ languages,
// smart AI auto-correction, filler cleanup, custom words, and the global
// hold-to-talk shortcut.

import { parseCustomVocab, type ParsedVocab, type VocabRule } from "./dictation-cleanup";
import { IS_WINDOWS } from "../platform";

export { parseCustomVocab, type ParsedVocab, type VocabRule };

export type DictationEngine = "cloud" | "local" | "windows";
export type WhisperModelTier = "base" | "small" | "turbo" | "parakeet";
export type DictationLanguage = "auto" | "en" | "tl" | "es" | "ja" | "ko" | "zh";
export type GlobalHotkeyPreset = "off" | "rctrl" | "ralt" | "ctrl_shift_space";

export interface DictationSettings {
  engine: DictationEngine;
  model: WhisperModelTier;
  language: DictationLanguage;
  cleanFillers: boolean;
  smartPolish: boolean;
  customVocab: string;
  globalHotkey: GlobalHotkeyPreset;
  chime: boolean;
}

export const WHISPER_MODELS: ReadonlyArray<{
  id: WhisperModelTier;
  repo: string;
  label: string;
  sizeNote: string;
  hint: string;
}> = [
  {
    id: "parakeet",
    repo: "ysdede/parakeet-tdt-0.6b-v2-onnx",
    label: "Parakeet",
    sizeNote: "~660 MB",
    hint: "NVIDIA's quick English model, with its own punctuation. Other languages use Balanced."
  },
  {
    id: "base",
    repo: "onnx-community/whisper-base",
    label: "Balanced",
    sizeNote: "~160 MB",
    hint: "Fast download, 99 languages, great everyday speed."
  },
  {
    id: "small",
    repo: "onnx-community/whisper-small",
    label: "Accurate",
    sizeNote: "~400 MB",
    hint: "Sharper on mixed accents, Taglish, and technical words."
  },
  {
    id: "turbo",
    repo: "onnx-community/whisper-large-v3-turbo",
    label: "Pro Turbo",
    sizeNote: "~1.5 GB",
    hint: "Top accuracy across 99 languages. Best with GPU acceleration."
  }
];

export const DICTATION_LANGUAGES: ReadonlyArray<{
  id: DictationLanguage;
  label: string;
  short: string;
}> = [
  { id: "auto", label: "Auto-detect", short: "Auto" },
  { id: "en", label: "English", short: "English" },
  { id: "tl", label: "Tagalog / Filipino", short: "Tagalog" },
  { id: "es", label: "Spanish", short: "Spanish" },
  { id: "ja", label: "Japanese", short: "Japanese" },
  { id: "ko", label: "Korean", short: "Korean" },
  { id: "zh", label: "Chinese", short: "Chinese" }
];

export const GLOBAL_HOTKEYS: ReadonlyArray<{
  id: GlobalHotkeyPreset;
  code: number;
  label: string;
  short: string;
  hint: string;
}> = [
  {
    id: "rctrl",
    code: 1,
    label: "Right Ctrl (hold)",
    short: "Right Ctrl",
    hint: "Hold Right Ctrl in any app to speak, let go to type your words."
  },
  {
    id: "ctrl_shift_space",
    code: 3,
    label: "Ctrl + Shift + Space (hold)",
    short: "Ctrl+Shift+Space",
    hint: "Handy on laptops that do not have a Right Ctrl key."
  },
  {
    id: "ralt",
    code: 2,
    label: "Right Alt (hold)",
    short: "Right Alt",
    hint: "Alternative single-thumb hold shortcut."
  },
  {
    id: "off",
    code: 0,
    label: "Off",
    short: "Off",
    hint: "Only use the microphone button inside HORMACHUELOS."
  }
];

const KEY_ENGINE = "hormachuelos.dictation.engine";
const KEY_MODEL = "hormachuelos.dictation.model";
const KEY_LANGUAGE = "hormachuelos.dictation.language";
const KEY_CLEAN = "hormachuelos.dictation.cleanFillers";
const KEY_POLISH = "hormachuelos.dictation.smartPolish";
const KEY_VOCAB = "hormachuelos.dictation.customVocab";
const KEY_HOTKEY = "hormachuelos.dictation.globalHotkey";
const KEY_CHIME = "hormachuelos.dictation.chime";
const KEY_LOCAL_PRIORITY_V1 = "hormachuelos.dictation.localPriorityV1";
const KEY_CLOUD_PRIORITY_V1 = "hormachuelos.dictation.cloudPriorityV1";
const KEY_AUTO_VOICE_V2 = "hormachuelos.dictation.autoVoiceV2";

const DEFAULT_VOCAB = "HORMACHUELOS";

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* keep running if storage is locked down */
  }
}

/**
 * Cloud Mic (Deepgram Nova-3 live streaming) is the default priority engine;
 * Local AI and Windows Live remain selectable and serve as automatic fallbacks.
 */
function validEngine(value: string | null): DictationEngine {
  if (value === "local") return "local";
  if (value === "windows") return IS_WINDOWS ? "windows" : "local";
  return "cloud";
}

/** Set once this computer has heard a take locally: its model is in the cache. */
export const LOCAL_USED_KEY = "hormachuelos.dictation.localUsed";

/**
 * Parakeet unless picked otherwise. Someone who already heard takes without
 * picking keeps Balanced, which is in their cache, instead of a new 660 MB download.
 */
function validModel(value: string | null): WhisperModelTier {
  if (value === "base" || value === "small" || value === "turbo" || value === "parakeet") return value;
  return readStorage(LOCAL_USED_KEY) === "1" ? "base" : "parakeet";
}

function validLanguage(value: string | null): DictationLanguage {
  return DICTATION_LANGUAGES.some((item) => item.id === value) ? (value as DictationLanguage) : "auto";
}

/** Off until the person turns it on, and only Windows has the key watcher. */
function validHotkey(value: string | null): GlobalHotkeyPreset {
  if (!IS_WINDOWS) return "off";
  return GLOBAL_HOTKEYS.some((item) => item.id === value) ? (value as GlobalHotkeyPreset) : "off";
}

let migratedPriority = false;
function ensureCloudPriorityMigrated() {
  if (migratedPriority) return;
  migratedPriority = true;
  if (readStorage(KEY_AUTO_VOICE_V2) === "1") return;
  writeStorage(KEY_AUTO_VOICE_V2, "1");
  writeStorage(KEY_CLOUD_PRIORITY_V1, "1");
  writeStorage(KEY_LOCAL_PRIORITY_V1, "1");
  // Move every install onto automatic cloud multi-tier routing + auto language detection.
  writeStorage(KEY_ENGINE, "cloud");
  writeStorage(KEY_LANGUAGE, "auto");
}

export function getDictationSettings(): DictationSettings {
  ensureCloudPriorityMigrated();
  const vocab = readStorage(KEY_VOCAB);
  return {
    engine: validEngine(readStorage(KEY_ENGINE)),
    model: validModel(readStorage(KEY_MODEL)),
    language: validLanguage(readStorage(KEY_LANGUAGE)),
    cleanFillers: readStorage(KEY_CLEAN) !== "off",
    smartPolish: readStorage(KEY_POLISH) !== "off",
    customVocab: vocab === null ? DEFAULT_VOCAB : vocab,
    globalHotkey: validHotkey(readStorage(KEY_HOTKEY)),
    chime: readStorage(KEY_CHIME) !== "off"
  };
}

const listeners = new Set<(settings: DictationSettings) => void>();

export function updateDictationSettings(patch: Partial<DictationSettings>): DictationSettings {
  if (patch.engine !== undefined) writeStorage(KEY_ENGINE, validEngine(patch.engine));
  if (patch.model !== undefined) writeStorage(KEY_MODEL, validModel(patch.model));
  if (patch.language !== undefined) writeStorage(KEY_LANGUAGE, validLanguage(patch.language));
  if (patch.cleanFillers !== undefined) writeStorage(KEY_CLEAN, patch.cleanFillers ? "on" : "off");
  if (patch.smartPolish !== undefined) writeStorage(KEY_POLISH, patch.smartPolish ? "on" : "off");
  if (patch.customVocab !== undefined) writeStorage(KEY_VOCAB, patch.customVocab);
  if (patch.globalHotkey !== undefined) writeStorage(KEY_HOTKEY, validHotkey(patch.globalHotkey));
  if (patch.chime !== undefined) writeStorage(KEY_CHIME, patch.chime ? "on" : "off");

  const current = getDictationSettings();
  listeners.forEach((listener) => listener(current));
  return current;
}

export function onDictationSettingsChange(listener: (settings: DictationSettings) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function hotkeyModeCode(preset: GlobalHotkeyPreset): number {
  return GLOBAL_HOTKEYS.find((item) => item.id === preset)?.code ?? 0;
}

export function hotkeyShortLabel(preset: GlobalHotkeyPreset): string {
  return GLOBAL_HOTKEYS.find((item) => item.id === preset)?.short ?? "Right Ctrl";
}

export function whisperModelSpec(tier: WhisperModelTier) {
  return WHISPER_MODELS.find((item) => item.id === tier) ?? WHISPER_MODELS[0];
}
