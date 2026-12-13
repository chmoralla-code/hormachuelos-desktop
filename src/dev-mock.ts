import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const win = (window: string) => ({ window, used: 20, limit: 100, remainingPct: 80, resetsAt: null });
const usage = { plan: "max10x", planLabel: "Max 10x", multiplier: 1, currency: "USD", fiveHour: win("5-hour"), weekly: win("Weekly"), models: [], totals: {}, plans: [] };
const settings = {
  provider: "openrouter", model: "openrouter/free", baseUrl: null, maxIterations: 50,
  theme: "light", recentProjects: [], permission: "workspace", approval: "auto",
  projectNames: {}, pinnedProjects: [], projectsDir: null, workspaceDir: null,
  plan: "free", agentMode: "none", reasoningEffort: "medium", keepRunningInTray: false,
  fullControl: false, controlPrompted: true
};
// A few sample chats from different days, so the sidebar's sections show in the preview.
const hoursAgo = (hours: number) => Date.now() - hours * 3600_000;
const threads = [
  { id: "t1", title: "Taho shop website", updatedMs: hoursAgo(30 * 24), pinned: true },
  { id: "t2", title: "Fix the GCash checkout button", updatedMs: hoursAgo(0.5) },
  { id: "t3", title: "Find the cheapest flight to Cebu", updatedMs: hoursAgo(2) },
  { id: "t4", title: "Roblox obby with 10 levels", updatedMs: hoursAgo(26) },
  { id: "t5", title: "Landing page for the fiesta", updatedMs: hoursAgo(4 * 24) },
  { id: "t6", title: "School thesis formatter", updatedMs: hoursAgo(12 * 24) }
];
// Fake answers for the calls the first screen needs; every other call answers null.
const answers: Record<string, unknown> = {
  get_settings: settings,
  mods_get: { commands: [], modes: [] },
  usage_summary: usage,
  list_threads: threads,
  "plugin:app|version": "0.0.0-preview"
};

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  mockWindows("main");
  // shortcut: unknown commands answer [] for lists, else null; add to `answers` when a screen needs more.
  mockIPC((cmd) => (cmd in answers ? answers[cmd] : /(^list_|_list$|_models$)/.test(cmd) ? [] : null), { shouldMockEvents: true });
}
