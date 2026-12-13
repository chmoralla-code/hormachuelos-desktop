import type { UsageWindow } from "../ipc";

/**
 * The Chat side's Research choice: how long the report should be. Kept free of
 * the DOM, so its test runs under plain node.
 */
export type ResearchLength = "short" | "standard" | "long";

export type CitationStyle = "apa" | "mla" | "chicago" | "ieee";

/** The lengths on offer, in the order the chips show them. */
export const RESEARCH_LENGTHS: readonly { id: ResearchLength; label: string }[] = [
  { id: "short", label: "Short" },
  { id: "standard", label: "Standard" },
  { id: "long", label: "Long" }
];

/** The length picked when Research is switched on. */
export const DEFAULT_LENGTH: ResearchLength = "standard";

/** Citation styles available for Research reports, shown in the style menu. */
export const CITATION_STYLES: readonly { id: CitationStyle; label: string; detail: string }[] = [
  { id: "apa", label: "APA", detail: "Psychology, Social Sciences, Business" },
  { id: "mla", label: "MLA", detail: "Humanities, Literature, Arts" },
  { id: "chicago", label: "Chicago", detail: "History, Publishing, General" },
  { id: "ieee", label: "IEEE", detail: "Engineering, Computer Science, Tech" }
];

export const DEFAULT_CITATION_STYLE: CitationStyle = "apa";

const CITATION_STYLE_KEY = "hormachuelos:citation-style";

/** Read the saved citation style cleanly; defaults to APA when unset or unavailable. */
export function loadCitationStyle(): CitationStyle {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(CITATION_STYLE_KEY) : null;
    if (raw && CITATION_STYLES.some((s) => s.id === raw)) return raw as CitationStyle;
  } catch {
    // Ignore storage access failures cleanly (e.g. private contexts or unit tests).
  }
  return DEFAULT_CITATION_STYLE;
}

/** Remember the picked citation style across Research runs and sessions. */
export function saveCitationStyle(style: CitationStyle): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(CITATION_STYLE_KEY, style);
  } catch {
    // Ignore storage errors cleanly.
  }
}

/**
 * What a report of each length costs, as the allowance check reserves it: the
 * weekly-used units one report spent, divided by the picked name's usage rate
 * (multiply by the rate for the name in use). Measured 2026-11-21, off-peak: the
 * largest of 5 measured runs on Chat for each length, plus 25%, rounded up -
 * short 9148648, standard 8839139, long 10293221.
 * Each length is capped at the next one's figure (short took standard's): cost
 * follows the topic more than the length, and "Make it Short" must mean a Short
 * report really fits.
 */
export const RESERVE_BASE: Record<ResearchLength, number> = {
  short: 8839139,
  standard: 8839139,
  long: 10293221
};

export type Fit =
  | { ok: true }
  | { ok: false; window: "5-hour" | "weekly"; resetsAt: number | null; shortFits: boolean };

/**
 * Whether a report of this length fits what the meter has left. Every window
 * with a limit (0 means switched off) must hold the reserve times the name's
 * usage rate; `peak` doubles it, as the meter counts peak-hour tokens double.
 * When both windows are short, the weekly one is named. `shortFits` says whether
 * a Short report would fit both.
 */
export function reportFits(
  summary: { fiveHour: UsageWindow; weekly: UsageWindow },
  rate: number,
  length: ResearchLength,
  base: Record<ResearchLength, number> = RESERVE_BASE,
  peak = false
): Fit {
  const lacks = (window: UsageWindow, of: ResearchLength) =>
    window.limit > 0 && window.limit - window.used < base[of] * rate * (peak ? 2 : 1);
  const weekly = lacks(summary.weekly, length);
  if (!weekly && !lacks(summary.fiveHour, length)) return { ok: true };
  return {
    ok: false,
    window: weekly ? "weekly" : "5-hour",
    resetsAt: (weekly ? summary.weekly : summary.fiveHour).resetsAt,
    shortFits: !lacks(summary.weekly, "short") && !lacks(summary.fiveHour, "short")
  };
}

/**
 * The fit `read` gives. A no is read once more after `refresh` has brought the
 * app's copy of the account window up to date (the copy can predate usage
 * coming back), and stands only if it is still a no. `refresh` says whether it
 * got anything; one that did not, or threw, keeps the first answer.
 */
export async function fitAfterRefresh(read: () => Promise<Fit>, refresh: () => Promise<boolean>): Promise<Fit> {
  const first = await read();
  if (first.ok) return first;
  return (await refresh().catch(() => false)) ? read() : first;
}

/**
 * The plain reason a report was held back, with when the window frees up.
 * `_now` is part of the call but unused: the times read from `resetsAt` alone.
 */
export function fitMessage(fit: Fit & { ok: false }, _now: Date): string {
  const first =
    fit.window === "5-hour"
      ? "A research report needs more than you have left in this 5-hour window."
      : "A research report needs more than you have left this week.";
  if (fit.resetsAt === null) return first;
  const at = new Date(fit.resetsAt);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return fit.window === "5-hour"
    ? `${first} It frees up at ${time}.`
    : `${first} It frees up on ${at.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })} at ${time}.`;
}

/**
 * Whether the meter counts this moment double: Monday to Friday, 01:00-04:00 and
 * 06:00-10:00 UTC. `is_peak` in src-tauri/src/usage.rs is the source of truth;
 * the app sends no peak flag to the page, so this copy must follow it.
 */
export function isPeak(now: Date): boolean {
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  const ts = now.getTime();
  // 0 = Monday: the epoch, 1970-01-01, was a Thursday.
  const weekday = (Math.floor(ts / DAY_MS) + 3) % 7;
  const hour = Math.floor((ts % DAY_MS) / HOUR_MS);
  return weekday < 5 && ((hour >= 1 && hour <= 3) || (hour >= 6 && hour <= 9));
}

/** The small grey line under a Research message: "Research · Standard · APA". */
export function researchChip(length: ResearchLength, style?: CitationStyle): string {
  const label = RESEARCH_LENGTHS.find((item) => item.id === length)?.label ?? "Standard";
  if (!style) return `Research · ${label}`;
  const styleLabel = CITATION_STYLES.find((item) => item.id === style)?.label ?? "APA";
  return `Research · ${label} · ${styleLabel}`;
}
