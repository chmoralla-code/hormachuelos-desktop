/**
 * The icons every tool call wears.
 *
 * One sheet (src/assets/tool-stickers.png) holds the base 42: pure-line
 * monochrome geometric outlines, six across and seven down in the order below.
 * Both sheets are white line strokes on transparent (no interior fill) and are
 * used as CSS masks (app.css), so every icon draws cleanly in the theme's own
 * text colour across light, gray, dark, custom accent, and mobile views. A
 * sticker element wraps a single masked glyph span, so a row that switches tools
 * only moves the mask position in place without rebuilding the DOM node.
 *
 * Stickers belong to tool work only: tool rows, burst lines, thinking rows,
 * and helpers. Step narration keeps plain prose without stickers.
 */

const SHEET: string[][] = [
  ["robot", "brain", "bulb", "gear", "laptop", "hourglass"],
  ["chat", "dumbbell", "terminal", "rocket", "eye", "chart"],
  ["palette", "copy", "magnifier", "sparkles", "stop", "trash"],
  ["book", "target", "braces", "globe", "branch", "pencil"],
  ["check", "upload", "mouse", "keyboard", "document", "play"],
  ["camera", "speaker", "folder", "link", "list", "move"],
  ["package", "dish", "chip", "newfile", "open", "joystick"]
];

/**
 * Helper and extra pure-line stickers (src/assets/helper-stickers.png, drawn
 * from brand/helper-stickers sheet): a second 6x3 sheet preserving fixed grid
 * dimensions for CSS masking on desktop, web, and mobile.
 */
const HELPER_SHEET: string[][] = [
  ["hammer", "quill", "wrench", "flask", "glasses", "clipboard"],
  ["binoculars", "bug", "zap", "broom", "languages", "map"],
  ["download", "diff", "history", "database", "shield", "server"]
];

interface Cell {
  col: number;
  row: number;
  columns: number;
  rows: number;
  sheet?: "helpers";
}

const CELLS = new Map<string, Cell>();
SHEET.forEach((names, row) => names.forEach((name, col) => CELLS.set(name, { col, row, columns: 6, rows: 7 })));
HELPER_SHEET.forEach((names, row) =>
  names.forEach((name, col) => CELLS.set(name, { col, row, columns: 6, rows: 3, sheet: "helpers" }))
);

/** Every name on the sheet, for the code that picks a sticker by work. */
export const STICKER_NAMES: ReadonlySet<string> = new Set(CELLS.keys());

/** The sticker beside each tool. Anything unlisted falls back via semantic keywords, then gear. */
const TOOL_STICKER: Record<string, string> = {
  read_file: "book",
  read_document: "book",
  read_page: "eye",
  write_file: "newfile",
  edit_file: "pencil",
  list_dir: "list",
  list_folder: "list",
  find_files: "target",
  glob: "target",
  grep: "magnifier",
  web_search: "globe",
  fetch_url: "link",
  generate_image: "palette",
  generate_video: "play",
  request_full_power: "chip",
  remember: "brain",
  use_skill: "bulb",
  save_skill: "bulb",
  research_plan: "map",
  update_plan: "list",
  knowledge_graph: "branch",
  schedule: "hourglass",
  browser_open: "open",
  browser_read: "eye",
  browser_click: "mouse",
  browser_type: "keyboard",
  browser_press: "keyboard",
  browser_scroll: "mouse",
  browser_hover: "target",
  browser_drag: "move",
  browser_upload: "upload",
  browser_screenshot: "camera",
  browser_sequence: "mouse",
  make_dir: "folder",
  delete_path: "trash",
  move_path: "move",
  copy_path: "copy",
  run_command: "terminal",
  command_output: "document",
  command_stop: "stop",
  check_project: "check",
  git_init: "branch",
  git_add_all: "branch",
  git_commit: "branch",
  git_status: "clipboard",
  git_diff: "diff",
  git_log: "history",
  git_push: "upload",
  git_pull: "download",
  task: "robot",
  crew: "clipboard",
  pi_run: "chip",
  pi_install: "package",
  pi_list: "list",
  ask_user: "chat",
  take_screenshot: "camera",
  watch_video: "play",
  view_image: "eye",
  done: "sparkles",
  helper: "robot",
  desktop_move: "mouse",
  desktop_click: "mouse",
  desktop_drag: "move",
  desktop_draw: "palette",
  desktop_scroll: "mouse",
  desktop_type: "keyboard",
  desktop_keys: "keyboard",
  desktop_find: "magnifier",
  desktop_screens: "laptop",
  desktop_windows: "laptop",
  desktop_focus: "target",
  desktop_launch: "rocket",
  desktop_wait: "hourglass",
  desktop_sequence: "mouse"
};

/** Mapped tool names, exported for tests. */
export const TOOL_STICKERS: Readonly<Record<string, string>> = TOOL_STICKER;

const FALLBACK = "gear";

const SHELL_TOOLS = new Set(["run_command", "bash", "shell", "powershell", "execute", "terminal", "cmd"]);

const DESC_FALLBACK_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:line\s+counts?|changed\s+line|stats?|metrics?|benchmark)\b/i, "chart"],
  [/^\s*(?:peek|preview)\b/i, "eye"],
  [/^\s*(?:scan|explore|survey)\b/i, "binoculars"],
  [/\b(?:diff|patch|changed\s+files|changes)\b/i, "diff"],
  [/\b(?:commits?|history|log)\b/i, "history"],
  [/\b(?:status|working\s+tree)\b/i, "clipboard"],
  [/\b(?:test|tests|testing|spec|specs)\b/i, "flask"],
  [/\b(?:build|compile|bundle)\b/i, "hammer"],
  [/\b(?:lint|typecheck|check|review|audit|inspect)\b/i, "glasses"],
  [/\b(?:clean|format|prune)\b/i, "broom"],
  [/\b(?:install|package|packages|dependenc(?:y|ies))\b/i, "package"],
  [/\b(?:server|process|processes|port|ports|docker|service|services)\b/i, "server"],
  [/\b(?:sql|database|supabase|migration|migrations|query|pymongo|mongo)\b/i, "database"],
  [/\b(?:auth|secret|token|permission|permissions|security|ssh)\b/i, "shield"],
  [/\b(?:search|grep|find)\b/i, "magnifier"],
  [/\b(?:list|folder|folders|directory|directories)\b/i, "list"],
  [/\bread\b/i, "book"],
  [/\b(?:delete|remove)\b/i, "trash"],
  [/\bcopy\b/i, "copy"],
  [/\b(?:move|rename)\b/i, "move"],
  [/\b(?:download|pull|fetch|clone)\b/i, "download"],
  [/\b(?:upload|push|publish)\b/i, "upload"],
  [/\b(?:branch|merge|rebase|pr)\b/i, "branch"],
  [/\b(?:bug|debug|error|errors|crash)\b/i, "bug"],
  [/\b(?:graph|map|tree|plan)\b/i, "map"]
];

const MCP_NAME_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:screenshot|camera|capture|snapshot|photo)\b/, "camera"],
  [/\b(?:sql|db|database|postgres|psql|supabase|sqlite|mysql|mongo|redis|schema|migration)\b/, "database"],
  [/\b(?:diff|patch|compare)\b/, "diff"],
  [/\b(?:history|log|commits|timeline|changelog)\b/, "history"],
  [/\b(?:auth|login|token|secret|password|credential|permission|shield|security|cert|ssh|gpg|oauth)\b/, "shield"],
  [/\b(?:server|service|daemon|process|port|container|docker|kubernetes|k8s|cluster|host|health)\b/, "server"],
  [/\b(?:pr|prs|pullrequest|branch|merge|commit|repo|github|gitlab|git)\b/, "branch"],
  [/\b(?:issue|issues|bug|crash|error|lint|debug|ticket)\b/, "bug"],
  [/\b(?:test|spec|verify)\b/, "flask"],
  [/\b(?:build|compile|bundle)\b/, "hammer"],
  [/\b(?:search|find|grep|lookup|query)\b/, "magnifier"],
  [/\b(?:read|doc|docs|manual|page|book)\b/, "book"],
  [/\b(?:edit|rename)\b/, "pencil"],
  [/\b(?:write|newfile)\b/, "newfile"],
  [/\b(?:delete|remove|trash)\b/, "trash"],
  [/\b(?:copy|duplicate)\b/, "copy"],
  [/\b(?:move|drag|transfer)\b/, "move"],
  [/\b(?:list|ls|dir|tree|folder)\b/, "list"],
  [/\b(?:download|pull|fetch)\b/, "download"],
  [/\b(?:upload|push|send)\b/, "upload"],
  [/\b(?:web|globe|url|http|link|browser|navigate|preview)\b/, "globe"],
  [/\b(?:video|play|audio)\b/, "play"],
  [/\b(?:image|palette|design|draw)\b/, "palette"],
  [/\b(?:chart|analytics|metrics|stats)\b/, "chart"],
  [/\b(?:plan|map|schedule)\b/, "map"]
];

/** Pick a specific sticker for a shell command from its command string and description. */
export function commandSticker(command: string, description?: string): string {
  const cmd = command.replace(/\s+/g, " ").trim();
  const desc = (description ?? "").replace(/\s+/g, " ").trim();

  if (
    /\bgit\s+diff\b[^\n;|&]*(?:--(?:short|num)?stat\b|--summary\b)|\bwc\s+-[lwc]\b|\bMeasure-Object\b/i.test(cmd) ||
    /\b(?:line\s+counts?|changed\s+line|stats?|metrics?|benchmark)\b/i.test(desc)
  ) {
    return "chart";
  }
  if (/^\s*(?:peek|preview)\b/i.test(desc)) return "eye";
  if (/^\s*(?:scan|explore|survey)\b/i.test(desc)) return "binoculars";
  if (/\bgit\s+diff\b[^\n;|&]*--name-(?:only|status)\b|\bgit\s+ls-files\b/i.test(cmd)) return "list";
  if (/\bgit\s+diff\b|(?:^|[\s;|&(])diff\s|\bCompare-Object\b/i.test(cmd)) return "diff";
  if (/\bgit\s+(?:log|show|blame|reflog|shortlog)\b/i.test(cmd)) return "history";
  if (/\bgit\s+status\b/i.test(cmd)) return "clipboard";
  if (/\bgit\s+push\b/i.test(cmd)) return "upload";
  if (/\bgit\s+(?:pull|fetch|clone)\b/i.test(cmd)) return "download";
  if (/\bgit\s+[a-z-]+/i.test(cmd)) return "branch";
  if (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:cargo|go|dotnet)\s+test\b|\b(?:pytest|vitest|jest|mocha|playwright|rspec|phpunit|ctest)\b|\bnode\s+--test\b|\bbun\s+test\b/i.test(
      cmd
    )
  ) {
    return "flask";
  }
  if (
    /\b(?:tsc|eslint|biome|oxlint|ruff|flake8|mypy|pyright|shellcheck|stylelint)\b|\bcargo\s+(?:check|clippy)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|typecheck|check)\b/i.test(
      cmd
    )
  ) {
    return "glasses";
  }
  if (
    /\b(?:prettier|rustfmt|gofmt|black|autopep8)\b|\bcargo\s+(?:fmt|clean)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:fmt|format|clean)\b|\bgit\s+clean\b/i.test(
      cmd
    )
  ) {
    return "broom";
  }
  if (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|compile|bundle)\b|\b(?:cargo|go|dotnet|vite|tauri|docker)\s+build\b|\b(?:rustc|gcc|g\+\+|clang|make|cmake|msbuild|esbuild|webpack|rollup|parcel)\b/i.test(
      cmd
    )
  ) {
    return "hammer";
  }
  if (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|remove|uninstall|update)\b|\b(?:pip3?|uv)\s+(?:install|add|sync|pip)\b|\bcargo\s+(?:add|install)\b|\b(?:brew|winget|choco|apt|apt-get|apk|pacman|composer)\s+(?:install|add|upgrade|update)\b|\bInstall-Module\b/i.test(
      cmd
    )
  ) {
    return "package";
  }
  if (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)\b|\b(?:tauri|next|vite|astro|nuxt)\s+dev\b|\b(?:uvicorn|gunicorn)\b|\bStart-Process\b/i.test(
      cmd
    )
  ) {
    return "rocket";
  }
  if (/\b(?:psql|sqlite3|mysql|mongosh|redis-cli|supabase|prisma|drizzle-kit|alembic|knex)\b/i.test(cmd)) {
    return "database";
  }
  if (/\b(?:ssh|scp|gpg|openssl|certutil|chmod|chown|icacls|whoami|sudo|keytool)\b|\bgh\s+auth\b/i.test(cmd)) {
    return "shield";
  }
  if (
    /\b(?:Get-Process|Stop-Process|Get-NetTCPConnection|Get-CimInstance|tasklist|taskkill|lsof|netstat|ss|systemctl|docker|kubectl|pm2)\b|(?:^|[\s;|&(])(?:ps|kill|pkill)\s/i.test(
      cmd
    )
  ) {
    return "server";
  }
  if (/\bgraphify\b|(?:^|[\s;|&(])tree(?:\s|$)/i.test(cmd)) return "map";
  if (/\bSelect-String\b|(?:^|[\s;|&(])(?:rg|grep|egrep|fgrep|findstr|sls|ag|ack)\s/i.test(cmd)) return "magnifier";
  if (/(?:^|[\s;|&(])(?:head|tail)\s|\bSelect-Object\s+-(?:First|Last)\b/i.test(cmd)) return "eye";
  if (/\bGet-Content\b|(?:^|[\s;|&(])(?:cat|gc|less|more|type)\s/i.test(cmd)) return "book";
  if (/\b(?:Get-ChildItem|Test-Path|Get-Item)\b|(?:^|[\s;|&(])(?:ls|dir|gci|fd|find|stat)(?:\s|$)/i.test(cmd)) {
    return "list";
  }
  if (/\bRemove-Item\b|(?:^|[\s;|&(])(?:rm|del|rmdir|unlink)\s/i.test(cmd)) return "trash";
  if (/\bCopy-Item\b|(?:^|[\s;|&(])(?:cp|copy|robocopy|rsync)\s/i.test(cmd)) return "copy";
  if (/\b(?:Move-Item|Rename-Item)\b|(?:^|[\s;|&(])(?:mv|move|ren)\s/i.test(cmd)) return "move";
  if (/\bNew-Item\b[^\n;|&]*-ItemType\s+Dir|(?:^|[\s;|&(])mkdir\s/i.test(cmd)) return "folder";
  if (/\b(?:New-Item|Set-Content|Add-Content|Out-File)\b|(?:^|[\s;|&(])(?:touch|tee)\s/i.test(cmd)) return "newfile";
  if (
    /\bwget\b|\bcurl\b[^\n;|&]*(?:\s-[oO]\b|--output\b)|\b(?:Invoke-WebRequest|iwr)\b[^\n;|&]*-OutFile\b/i.test(cmd)
  ) {
    return "download";
  }
  if (/\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b|(?:^|[\s;|&(])curl\s/i.test(cmd)) return "globe";
  if (/(?:^|[\s;|&(])(?:gh|wrangler|vercel|flyctl|railway|aws|gcloud|az)\s/i.test(cmd)) {
    if (/\bpr\b/i.test(cmd)) return "branch";
    if (/\bissue\b/i.test(cmd)) return "bug";
    if (/\b(?:deploy|publish)\b/i.test(cmd)) return "rocket";
    return "globe";
  }
  if (/\b(?:ffmpeg|ffprobe|yt-dlp)\b/i.test(cmd)) return "play";
  if (/\b(?:magick|convert)\b/i.test(cmd)) return "palette";
  if (/(?:^|[\s;|&(])(?:node|bun|python3?|py|tsx|deno)\s/i.test(cmd)) return "braces";

  for (const [pattern, name] of DESC_FALLBACK_RULES) {
    if (pattern.test(desc)) return name;
  }
  return "terminal";
}

function toolNameSticker(tool: string): string {
  const normalized = tool
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .toLowerCase();
  for (const [pattern, name] of MCP_NAME_RULES) {
    if (pattern.test(normalized)) return name;
  }
  return FALLBACK;
}

/** The sticker name a tool wears. */
export function toolSticker(tool: string, args?: Record<string, unknown>): string {
  if (SHELL_TOOLS.has(tool)) {
    const command = typeof args?.["command"] === "string" ? args["command"] : typeof args?.["cmd"] === "string" ? args["cmd"] : "";
    const description =
      typeof args?.["description"] === "string"
        ? args["description"]
        : typeof args?.["summary"] === "string"
          ? args["summary"]
          : "";
    if (command.trim() || description.trim()) return commandSticker(command, description);
    return "terminal";
  }
  return TOOL_STICKER[tool] ?? toolNameSticker(tool);
}

/** Point a sticker element at another cell of the sheet, in place. */
export function setSticker(element: HTMLElement, name: string): void {
  const cell = CELLS.get(name) ?? CELLS.get(FALLBACK)!;
  if (element.dataset["sticker"] === name) return;
  element.dataset["sticker"] = name;
  if (cell.sheet) element.dataset["sheet"] = cell.sheet;
  else delete element.dataset["sheet"];
  const position = `${(cell.col * 100) / (cell.columns - 1)}% ${(cell.row * 100) / (cell.rows - 1)}%`;
  element.style.setProperty("--sticker-pos", position);
}

/**
 * A fresh tool icon. Renders unframed at 16px via CSS mask; the row's status
 * class decides whether it breathes calmly while running or stays still.
 */
export function sticker(name: string): HTMLSpanElement {
  const element = document.createElement("span");
  element.className = "sticker";
  element.setAttribute("aria-hidden", "true");
  const glyph = document.createElement("span");
  glyph.className = "sticker-glyph";
  element.append(glyph);
  setSticker(element, name);
  return element;
}
