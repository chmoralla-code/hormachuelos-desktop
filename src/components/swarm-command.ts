/**
 * /swarm in the chat box: split this one task across helpers, sized to the
 * job (main.ts sends it with `swarm: true`; agent.rs plans the crew). This is
 * the app's side of when it cannot run, said before anything is sent. The
 * engine checks the same things again (`swarm_on`).
 */

/** The modes whose runs split a job; Fast, Agentic and Motion do not. */
const SPLITTING_MODES = ["none", "plan", "ask", "build", "ultra"];

/** Whether a message is the /swarm command. It is read with files attached
 *  too, unlike the other commands: a mockup is often what a job is split from. */
export function isSwarmCommand(text: string): boolean {
  return /^\/swarm(\s|$)/.test(text.trim());
}

/** What follows "/swarm" in a sent message, as typed (its leading space or
 *  line break kept); null when the message is not the command. The bubble
 *  shows the word on its own and this after it. */
export function swarmRest(text: string): string | null {
  return isSwarmCommand(text) ? text.replace(/^\s*\/swarm/, "") : null;
}

/** The Helpers at once choice a settings file holds: Automatic, or a number. */
export function helperChoice(settings: { swarmAuto?: boolean; swarmWorkers?: number }): number | "auto" {
  return settings.swarmAuto ? "auto" : (settings.swarmWorkers ?? 0);
}

/** What saving a choice sends to `set_swarm_workers`: the number, and whether it is Automatic. */
export function helperSave(choice: number | string): [workers: number, auto: boolean] {
  return choice === "auto" ? [0, true] : [Number(choice) || 0, false];
}

/** Why a /swarm cannot run right now, as the toast says it; null when it can. */
export function swarmRefusal(input: { words: string; hasProject: boolean; freeModel: boolean; mode: string }): string | null {
  if (!input.words.trim()) return "Type the task after /swarm";
  if (!input.hasProject) return "Open a project first - helpers split the work by files";
  if (input.freeModel) return "Helpers don't run on free models - pick another model";
  if (!SPLITTING_MODES.includes(input.mode)) return "/swarm works in Build, Ultra, Plan and Ask - switch mode first";
  return null;
}
