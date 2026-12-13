/**
 * What a step did, in words for someone who does not code: "Read lib.rs",
 * "Searched the code for “TODO”", "Ran the tests". A command reads as the
 * plain description the AI gave with it; without one, as a guess from what it
 * runs. Opening a row still shows the real command, path or query.
 */

type Args = Record<string, unknown>;
/** [while it runs, once it is done] */
type Tenses = [string, string];

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function quoted(value: unknown, max = 60): string {
  const flat = text(value);
  if (!flat) return "";
  return `“${flat.length > max ? `${flat.slice(0, max - 1)}…` : flat}”`;
}

function fileName(value: unknown): string {
  const parts = text(value).split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/** "example.com" from an address, "plans.html" from a path. */
function placeName(value: unknown): string {
  const raw = text(value);
  if (/^https?:\/\//i.test(raw)) {
    try {
      return new URL(raw).hostname.replace(/^www\./, "");
    } catch {
      return raw;
    }
  }
  return fileName(raw);
}

function capitalized(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function later(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1);
}

/** Kinds of work a command does, each found by what it runs. */
const COMMAND_KINDS: [RegExp, Tenses][] = [
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bcargo\s+test\b|\bpytest\b|\bvitest\b|\bjest\b|\bnode\s+--test\b|\bgo\s+test\b/i, ["Running the tests", "Ran the tests"]],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci)\b|\bpip3?\s+install\b|\bcargo\s+(?:add|install)\b|\bwinget\s+install\b|\bInstall-Module\b/i, ["Installing packages", "Installed packages"]],
  [/\b(?:npm|pnpm|yarn|bun)\s+run\s+build\b|\bcargo\s+(?:build|check)\b|\btsc\b|\bvite\s+build\b/i, ["Building the project", "Built the project"]],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start)\b/i, ["Starting the app", "Started the app"]],
  [/\bgit\s+commit\b/i, ["Saving a version", "Saved a version"]],
  [/\bgit\s+push\b/i, ["Uploading changes", "Uploaded changes"]],
  [/\bgit\s+(?:status|diff|log|show)\b/i, ["Checking what changed", "Checked what changed"]],
  [/\bSelect-String\b|(?:^|[\s;|&(])(?:grep|rg|findstr|sls)\s/i, ["Searching files", "Searched files"]],
  [/\bGet-Content\b|(?:^|[\s;|&(])(?:cat|gc|head|tail)\s/i, ["Reading files", "Read files"]],
  [/\bGet-ChildItem\b|\bTest-Path\b|(?:^|[\s;|&(])(?:ls|dir|gci|tree)(?:\s|$)/i, ["Looking through folders", "Looked through folders"]],
  [/\bRemove-Item\b|(?:^|[\s;|&(])(?:rm|del|rmdir)\s/i, ["Deleting files", "Deleted files"]],
  [/\bCopy-Item\b|(?:^|[\s;|&(])(?:cp|copy|robocopy)\s/i, ["Copying files", "Copied files"]],
  [/\b(?:Move-Item|Rename-Item)\b|(?:^|[\s;|&(])(?:mv|move|ren)\s/i, ["Moving files", "Moved files"]],
  [/\b(?:New-Item|Set-Content|Add-Content|Out-File)\b|(?:^|[\s;|&(])mkdir\s/i, ["Writing files", "Wrote files"]],
  [/\b(?:Invoke-WebRequest|Invoke-RestMethod)\b|(?:^|[\s;|&(])(?:curl|wget|iwr|irm)\s/i, ["Fetching a web address", "Fetched a web address"]],
  [/\b(?:Get-Process|Stop-Process)\b|\btask(?:list|kill)\b/i, ["Checking running programs", "Checked running programs"]]
];

/** A script the command runs by name: "node scripts/sync-mirror.mjs" -> "sync-mirror.mjs". */
const SCRIPT = /(?:^|[\s;|&(])(?:node|python3?|py|deno|bun|tsx)\s+(?:[\w-]+\s+)*?["']?([^\s"';|&]+\.(?:m?[jt]s|cjs|py))\b/i;

/**
 * A command's work in plain words, guessed from what it runs: the first two
 * kinds of work it does, in the order it does them.
 */
export function commandGist(command: string): Tenses {
  const found: { at: number; words: Tenses }[] = [];
  for (const [pattern, words] of COMMAND_KINDS) {
    const match = pattern.exec(command);
    if (match) found.push({ at: match.index, words });
  }
  const script = SCRIPT.exec(command);
  if (script) {
    const name = fileName(script[1]);
    found.push({ at: script.index, words: [`Running ${name}`, `Ran ${name}`] });
  }
  found.sort((a, b) => a.at - b.at);
  const kinds = found.slice(0, 2).map((entry) => entry.words);
  if (kinds.length === 0) return ["Running a command", "Ran a command"];
  if (kinds.length === 1) return kinds[0];
  return [`${kinds[0][0]} and ${later(kinds[1][0])}`, `${kinds[0][1]} and ${later(kinds[1][1])}`];
}

/** Both tenses of one step's words, or null for a tool with no plain wording. */
function tenses(name: string, args: Args): Tenses | null {
  const file = fileName(args["path"]);
  const on = (running: string, done: string, what: string, fallback: string): Tenses =>
    [`${running} ${what || fallback}`, `${done} ${what || fallback}`];
  switch (name) {
    case "run_command":
      return commandGist(text(args["command"] ?? args["cmd"]));
    case "read_file":
      return on("Reading", "Read", file, "a file");
    case "write_file":
      return on("Writing", "Wrote", file, "a file");
    case "edit_file":
      return on("Editing", "Edited", file, "a file");
    case "delete_path":
      return on("Deleting", "Deleted", file, "a file");
    case "make_dir":
      return on("Making", "Made", file ? `the ${file} folder` : "", "a folder");
    case "move_path":
      return on("Moving", "Moved", fileName(args["from"]), "a file");
    case "copy_path":
      return on("Copying", "Copied", fileName(args["from"]), "a file");
    case "list_dir":
      return on("Looking inside", "Looked inside", file && file !== "." ? `the ${file} folder` : "", "the project folder");
    case "grep":
      return on("Searching the code for", "Searched the code for", quoted(args["query"] ?? args["pattern"]), "a word");
    case "glob": {
      const pattern = text(args["pattern"]);
      const kind = /^(?:\*\*\/)?\*\.(\w+)$/.exec(pattern);
      return kind
        ? [`Looking for .${kind[1]} files`, `Looked for .${kind[1]} files`]
        : on("Looking for files matching", "Looked for files matching", quoted(pattern), "a name");
    }
    case "web_search": {
      const queries = Array.isArray(args["queries"]) ? args["queries"] : [];
      return on("Searching the web for", "Searched the web for", quoted(args["query"] ?? queries[0]), "an answer");
    }
    case "command_output":
      return ["Checking on a running command", "Checked on a running command"];
    case "command_stop":
      return ["Stopping a running command", "Stopped a running command"];
    case "check_project":
      return ["Checking the project for errors", "Checked the project for errors"];
    case "take_screenshot":
      return text(args["target"]).toLowerCase() === "screen" || text(args["target"]).toLowerCase() === "desktop"
        ? ["Taking a picture of the screen", "Took a picture of the screen"]
        : ["Taking a picture of the page", "Took a picture of the page"];
    case "browser_screenshot":
      return ["Taking a picture of the page", "Took a picture of the page"];
    case "browser_sequence":
      return ["Running browser steps", "Ran browser steps"];
    case "browser_open":
      return on("Opening", "Opened", placeName(args["url"] ?? args["path"]), "a page");
    case "browser_read":
      return ["Reading the page", "Read the page"];
    case "browser_click":
      return on("Clicking", "Clicked", quoted(args["text"]), "on the page");
    case "browser_hover":
      return on("Pointing at", "Pointed at", quoted(args["text"]), "the page");
    // What is typed may be a password or a code: it never reaches the row.
    case "browser_type":
      return ["Typing into the page", "Typed into the page"];
    case "browser_press":
      return on("Pressing", "Pressed", text(args["key"]), "a key");
    case "browser_scroll": {
      const target = quoted(args["text"]);
      return target ? [`Scrolling to ${target}`, `Scrolled to ${target}`] : ["Scrolling the page", "Scrolled the page"];
    }
    case "browser_drag":
      return ["Dragging on the page", "Dragged on the page"];
    case "browser_upload":
      return ["Adding files to the page", "Added files to the page"];
    case "desktop_click":
      return on("Clicking", "Clicked", quoted(args["element"]), "on the screen");
    case "desktop_type":
      return ["Typing", "Typed"];
    case "desktop_keys":
      return ["Pressing keys", "Pressed keys"];
    case "desktop_launch":
      return on("Opening", "Opened", placeName(args["target"]), "a program");
    case "desktop_focus":
      return on("Switching to", "Switched to", text(args["window"]), "a window");
    case "desktop_scroll":
      return ["Scrolling", "Scrolled"];
    case "desktop_move":
      return ["Moving the pointer", "Moved the pointer"];
    case "desktop_drag":
      return ["Dragging", "Dragged"];
    case "desktop_draw":
      return ["Drawing", "Drew"];
    case "desktop_find":
      return ["Reading the window", "Read the window"];
    case "desktop_wait":
      return ["Waiting", "Waited"];
    case "desktop_screens":
      return ["Checking the screens", "Checked the screens"];
    case "desktop_windows":
      return ["Checking the open windows", "Checked the open windows"];
    case "desktop_sequence":
      return ["Running desktop steps", "Ran desktop steps"];
    case "view_image":
      return on("Looking at", "Looked at", fileName(args["path"] ?? (Array.isArray(args["paths"]) ? args["paths"][0] : "")), "a picture");
    case "watch_video":
      return on("Watching", "Watched", file, "a video");
    case "generate_image":
      return ["Making a picture", "Made a picture"];
    case "generate_video":
      return ["Making a video", "Made a video"];
    case "remember":
      return ["Saving a note", "Saved a note"];
    case "use_skill":
      return on("Using the skill", "Used the skill", quoted(args["name"]), "");
    case "save_skill":
      return ["Saving a skill", "Saved a skill"];
    case "request_full_power":
      return ["Asking for full access", "Asked for full access"];
    case "update_plan":
      return ["Updating the plan", "Updated the plan"];
    case "knowledge_graph":
      return ["Looking up the project map", "Looked up the project map"];
    default:
      return null;
  }
}

/**
 * A step's row in plain words, or null when the tool has none (a connector's
 * own tool keeps its label). A command the AI described reads as that line.
 */
export function plainStep(name: string, args: Args, running: boolean): string | null {
  if (name === "run_command") {
    const described = text(args["description"]);
    if (described) return capitalized(described);
  }
  const words = tenses(name, args);
  return words ? words[running ? 0 : 1].trim() : null;
}
