/**
 * What a failed run says, by the kind of failure the engine sent with it
 * (`run_error_code` in src-tauri/src/agent.rs): what happened, in plain words,
 * and the one thing to do next. The engine's own text stays one click away
 * ("Copy details") for support. House names only: never a provider or a
 * model's real maker.
 */

import type { RunErrorCode } from "./ipc";

/** What the card's button does; main.ts wires each to the app. */
export type RunErrorAction = "sign_in" | "settings" | "retry" | "new_chat" | "plans" | "models";

export interface RunErrorCard {
  title: string;
  line: string;
  action: RunErrorAction;
  actionLabel: string;
}

/** "limit" and "full" are not here: the usage divider and the free-model notice already explain them. */
const CARDS: Record<Exclude<RunErrorCode, "limit" | "full">, RunErrorCard> = {
  signed_out: {
    title: "You were signed out",
    line: "Sign in again to keep going. This chat is saved.",
    action: "sign_in",
    actionLabel: "Sign in again"
  },
  key_refused: {
    title: "Your API key was refused",
    line: "The provider no longer accepts the key you saved. Check or replace it in Settings.",
    action: "settings",
    actionLabel: "Open Settings"
  },
  no_credit: {
    title: "Your provider account is out of credit",
    line: "Top it up with that provider, or pick another model.",
    action: "models",
    actionLabel: "Choose another model"
  },
  busy: {
    title: "The AI is busy right now",
    line: "This is usually brief. Try again in a minute.",
    action: "retry",
    actionLabel: "Try again"
  },
  model_limit: {
    title: "This model is at its limit for now",
    line: "Pick another model, or try again after it resets.",
    action: "models",
    actionLabel: "Choose another model"
  },
  plan: {
    title: "This model needs a plan",
    line: "Choose a plan, then send your message again.",
    action: "plans",
    actionLabel: "See plans"
  },
  offline: {
    title: "Can't reach HORMACHUELOS",
    line: "Check your internet connection, then try again.",
    action: "retry",
    actionLabel: "Try again"
  },
  stalled: {
    title: "The reply stopped partway",
    line: "Try again. If it keeps happening, break the task into smaller steps.",
    action: "retry",
    actionLabel: "Try again"
  },
  too_long: {
    title: "This chat is too long for the model",
    line: "Keep going in a new chat. This one stays in your sidebar.",
    action: "new_chat",
    actionLabel: "New chat"
  },
  provider_error: {
    title: "Your provider sent back an error",
    line: "Check your account and model with that provider, or pick another model.",
    action: "models",
    actionLabel: "Choose another model"
  },
  provider_empty: {
    title: "Your provider sent back no answer",
    line: "Check the provider's address and model name in Settings, or pick another model.",
    action: "settings",
    actionLabel: "Open Settings"
  },
  provider_offline: {
    title: "Can't reach your provider",
    line: "Check the provider's address in Settings and your internet connection, then try again.",
    action: "retry",
    actionLabel: "Try again"
  },
  unknown: {
    title: "Something went wrong",
    line: "Try again. If it keeps happening, send us feedback with the copied details.",
    action: "retry",
    actionLabel: "Try again"
  }
};

/** The card for a failed run; a code this app does not know reads as "Something went wrong". */
export function runErrorCard(code: RunErrorCode | undefined, said?: string): RunErrorCard {
  const card = CARDS[code as keyof typeof CARDS] ?? CARDS.unknown;
  const words = code === "provider_error" ? providerWords(said) : "";
  return words ? { ...card, line: `It said: "${words}". ${card.line}` } : card;
}

/**
 * What the user's own provider said, out of the engine's line
 * ("<provider> returned 404: <words>", "<provider> stream cut before any
 * output: {json}"): the part after the first ": ", the JSON's message when it
 * is one, cut to a card's length.
 */
export function providerWords(said: string | undefined): string {
  if (!said) return "";
  const colon = said.indexOf(": ");
  let words = (colon >= 0 ? said.slice(colon + 2) : said).trim();
  try {
    const parsed = JSON.parse(words);
    const message = parsed?.error?.message ?? parsed?.message ?? (typeof parsed?.error === "string" ? parsed.error : null);
    if (typeof message === "string" && message.trim()) words = message.trim();
  } catch {
    // Not JSON: the words as they came.
  }
  return words.length > 240 ? `${words.slice(0, 239)}…` : words;
}

/** Kinds where sending again would hit the same wall: queued messages wait for the person. */
export function runErrorBlocks(code: RunErrorCode | undefined): boolean {
  return (
    code === "signed_out" ||
    code === "key_refused" ||
    code === "no_credit" ||
    code === "model_limit" ||
    code === "plan"
  );
}
