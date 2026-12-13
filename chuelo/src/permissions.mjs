// Three levels, mirroring the desktop app's vocabulary:
//   ask   - writes, commands, and paths outside the project ask first
//   auto  - reads run free; writes and commands still ask
//   full  - nothing asks
// A non-interactive run (CI, a pipe) never silently writes: unless the level is
// full or --yes was passed, the tool gets a readable denial instead.

const WRITE_ACTIONS = new Set(["write", "edit"]);
const RUN_ACTIONS = new Set(["command"]);

export function createAuthorizer({ mode = "ask", assumeYes = false, interactive = false, question }) {
  const remembered = new Set();

  async function ask(prompt, action) {
    if (assumeYes) return true;
    if (!interactive || typeof question !== "function") return false;
    const answer = String(await question(`${prompt} [y/N/a] `)).trim().toLowerCase();
    if (answer === "a") {
      // Keyed by action, the same key authorize() checks below.
      remembered.add(action);
      return true;
    }
    return answer === "y" || answer === "yes";
  }

  /**
   * @param {{action: "read"|"write"|"edit"|"command"|"outside", target: string, detail?: string}} request
   */
  async function authorize(request) {
    const { action, target, detail } = request;
    if (mode === "full") return true;
    if (action === "read") return true;
    if (mode === "auto" && !WRITE_ACTIONS.has(action) && !RUN_ACTIONS.has(action) && action !== "outside") return true;
    if (remembered.has(action)) return true;
    const label =
      action === "command"
        ? `Run this command?\n  ${target}`
        : action === "outside"
          ? `Touch a path outside the project?\n  ${target}`
          : action === "write"
            ? `Write this file?\n  ${target}`
            : `Edit this file?\n  ${target}`;
    return ask(detail ? `${label}\n  ${detail}` : label, action);
  }

  return { authorize, mode };
}

export function denialFor(action, target) {
  return {
    ok: false,
    content: `Denied: ${action} on ${target}. The user or the current permission level did not allow it. Do not retry the same call; ask the user to change the permission level or pick a different approach.`
  };
}
