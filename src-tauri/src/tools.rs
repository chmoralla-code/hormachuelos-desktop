use crate::attachments;
use anyhow::{anyhow, bail, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const MAX_FILE_READ_BYTES: usize = 200_000;
pub const MAX_LIST_DIR_ENTRIES: usize = 2_000;
pub const MAX_COMMAND_OUTPUT_BYTES: usize = 50_000;
pub const MAX_COMMAND_TIMEOUT_SECS: u64 = 300;
pub const MAX_GREP_MATCHES: usize = 200;
/// How many files one grep reads before it gives up. The walk itself is cheap;
/// the budget is for the reading, so a search over a huge tree answers within a
/// moment instead of stalling the run.
pub const GREP_MAX_SCAN: usize = 20_000;

/// How long a pipe reader gets after its process has finished. A command can
/// leave a grandchild behind - a dev server, a headless browser - and that
/// grandchild keeps the pipe open, so waiting on the reader without a deadline
/// would hang the run on output that is never coming.
pub const PIPE_DRAIN_GRACE: Duration = Duration::from_millis(750);

pub type ConsoleLineCallback = dyn Fn(&str, &str) + Send + Sync;

/// Runtime context for tool execution.
#[derive(Clone)]
pub struct ToolRunContext {
    /// Base directory for relative paths — the open project, or the default
    /// workspace folder when the user runs without a project.
    pub root: PathBuf,
    /// When true the user granted "Full PC" access: paths may point anywhere.
    pub unrestricted: bool,
    pub cancel: Arc<AtomicBool>,
    pub on_console_line: Option<Arc<ConsoleLineCallback>>,
    pub checkpoint_dir: PathBuf,
    pub session_id: String,
    /// Which agent run this context belongs to. Background commands started
    /// under it are tagged with it, so a run that ends stopped or failed can
    /// take down the processes it leaked without touching an earlier run's
    /// preview server.
    pub run_id: u64,
    /// Needed by computer use: the browser lives in the webview, so the tool
    /// asks the window to act through an event.
    pub app: Option<tauri::AppHandle>,
}

/// A fresh id for each agent run; jobs started under it answer to it.
pub fn next_run_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::SeqCst)
}

/// Note how a file stands after this run changed it, for the check `done`
/// runs (see `checkpoint::verify`). Best effort: the change itself already
/// happened, so a journal that cannot be written never fails the step.
fn record_written(ctx: &ToolRunContext, path: &Path) {
    let _ = crate::checkpoint::record_written(&ctx.checkpoint_dir, &ctx.session_id, path);
}

pub const TOOL_NAMES: &[&str] = &[
    "read_file",
    "write_file",
    "edit_file",
    "list_dir",
    "glob",
    "grep",
    "web_search",
    "generate_image",
    "generate_video",
    "make_dir",
    "delete_path",
    "move_path",
    "copy_path",
    "run_command",
    "command_output",
    "command_stop",
    "check_project",
    "git_init",
    "git_add_all",
    "git_commit",
    "git_status",
    "ask_user",
    "remember",
    "update_plan",
    "knowledge_graph",
    "use_skill",
    "save_skill",
    "task",
    "pi_run",
    "pi_install",
    "pi_list",
    "browser_open",
    "browser_click",
    "browser_type",
    "browser_press",
    "browser_scroll",
    "browser_read",
    "browser_hover",
    "browser_drag",
    "browser_upload",
    "browser_screenshot",
    "browser_sequence",
    "take_screenshot",
    "watch_video",
    "view_image",
    "desktop_move",
    "desktop_click",
    "desktop_drag",
    "desktop_draw",
    "desktop_scroll",
    "desktop_type",
    "desktop_keys",
    "desktop_screens",
    "desktop_windows",
    "desktop_focus",
    "desktop_launch",
    "desktop_wait",
    "desktop_find",
    "desktop_sequence",
    "device_list",
    "device_open",
    "device_screenshot",
    "device_do",
    "device_close",
    "done",
];

pub fn tool_schemas() -> Value {
    // Web search comes from its own module, next to the runner it drives, so
    // the schema and the code that answers it cannot drift apart.
    let mut tools = serde_json::json!([
        { "type": "function", "function": { "name": "read_file", "description": "Read a text file and return it as UTF-8. Use offset/limit (0-based line offset and line count) to page through large files. Content is capped at 200 KB per read and reports truncated=true when it was cut.", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "Path to the file (relative to the workspace, or absolute)" }, "offset": { "type": "number", "description": "Optional 0-based first line to return" }, "limit": { "type": "number", "description": "Optional number of lines to return" } }, "required": ["path"] } } },
        { "type": "function", "function": { "name": "write_file", "description": "Create or overwrite a text file, creating parent folders as needed.", "parameters": { "type": "object", "properties": { "path": { "type": "string" }, "content": { "type": "string" } }, "required": ["path", "content"] } } },
        { "type": "function", "function": { "name": "edit_file", "description": "Replace an exact unique string in a file. Set replaceAll to replace every occurrence. To make several changes to the same file, pass them all at once in edits (applied in order, all or nothing) instead of calling edit_file once per change.", "parameters": { "type": "object", "properties": { "path": { "type": "string" }, "old_string": { "type": "string" }, "new_string": { "type": "string" }, "replaceAll": { "type": "boolean" }, "edits": { "type": "array", "description": "Several replacements in this file, in order. Use instead of old_string/new_string.", "items": { "type": "object", "properties": { "old_string": { "type": "string" }, "new_string": { "type": "string" }, "replaceAll": { "type": "boolean" } }, "required": ["old_string", "new_string"] } } }, "required": ["path"] } } },
        { "type": "function", "function": { "name": "list_dir", "description": "List entries of a directory (up to 2000).", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "Directory path; empty for the workspace root" } } } } },
        { "type": "function", "function": { "name": "glob", "description": "Find files by glob pattern, e.g. src/**/*.ts or an absolute pattern.", "parameters": { "type": "object", "properties": { "pattern": { "type": "string" }, "path": { "type": "string", "description": "Optional folder the pattern is relative to; defaults to the workspace root" } }, "required": ["pattern"] } } },
        { "type": "function", "function": { "name": "grep", "description": "Search text files for a case-insensitive substring; returns file:line matches. Searches the workspace by default, or the folder named by path (an absolute path is allowed).", "parameters": { "type": "object", "properties": { "query": { "type": "string" }, "globFilter": { "type": "string", "description": "Optional filename filter like *.rs" }, "path": { "type": "string", "description": "Optional folder to search; defaults to the workspace root" } }, "required": ["query"] } } },
        { "type": "function", "function": { "name": "make_dir", "description": "Create a directory, including any missing parents.", "parameters": { "type": "object", "properties": { "path": { "type": "string" } }, "required": ["path"] } } },
        { "type": "function", "function": { "name": "delete_path", "description": "Delete a file, or a directory when recursive is true. Deleting a non-empty directory without recursive fails.", "parameters": { "type": "object", "properties": { "path": { "type": "string" }, "recursive": { "type": "boolean", "description": "Delete a directory and everything inside it" } }, "required": ["path"] } } },
        { "type": "function", "function": { "name": "move_path", "description": "Move or rename a file or directory. Fails if the destination already exists.", "parameters": { "type": "object", "properties": { "from": { "type": "string" }, "to": { "type": "string" } }, "required": ["from", "to"] } } },
        { "type": "function", "function": { "name": "copy_path", "description": "Copy a file or directory (recursively) to a new location.", "parameters": { "type": "object", "properties": { "from": { "type": "string" }, "to": { "type": "string" } }, "required": ["from", "to"] } } },
        { "type": "function", "function": { "name": "run_command", "description": "Run a shell command with hidden Windows PowerShell 5.1 in the workspace directory. Streams output to Console. Never run `expo start` / `npx expo start` for an Expo (React Native) app: the app's own Run on phone button in the top bar starts it and shows the QR code for Expo Go - when the user wants to see the app on their phone, tell them to click Run on phone. Keep quoting simple: a nested \"...\" inside a double-quoted string can break its parser (write .Replace('x','') with single quotes, or build the value in a variable first). Native tools like git write progress to stderr, which can look like a failure - check the real result before retrying. Commands are stopped after five minutes unless timeoutSecs asks for longer - give a long render, video encode or test suite the minutes it needs (up to 3600) instead of pushing it to the background, so its result comes back with the call. A dev server or a watcher never ends, so it goes in the background: set background true, optionally with waitFor (text that means it is ready, e.g. \"Local:\" or \"BUILD SUCCESSFUL\"). It returns an id at once and keeps running; read it with command_output and end it with command_stop.", "parameters": { "type": "object", "properties": { "command": { "type": "string" }, "description": { "type": "string", "description": "What this command does, in a few plain words for someone who does not code, e.g. \"Look at the project's folders\", \"Run the tests\", \"Start the website\". Shown to the user instead of the command; never put a password or key in it." }, "timeoutSecs": { "type": "number", "description": "How long the command may run before it is stopped (default 300, max 3600)" }, "background": { "type": "boolean", "description": "Start it and return at once with an id; it keeps running across steps and runs until stopped or the app closes" }, "waitFor": { "type": "string", "description": "With background: wait until this text shows up in its output (case-insensitive) before returning" }, "waitSeconds": { "type": "number", "description": "With background: the longest to wait before returning (default 3, or 60 with waitFor; max 240)" } }, "required": ["command"] } } },
        { "type": "function", "function": { "name": "command_output", "description": "Read what a background command printed since the last read, and whether it is still running (with its exit code once it ended). It waits while the command runs (60 seconds unless you pass waitSeconds, up to 240) and returns the moment the command ends or waitFor shows up - so to wait out a build, call it once with a long waitSeconds instead of checking again and again; every check is a full step. Pass waitSeconds 0 only to glance at the output right now.", "parameters": { "type": "object", "properties": { "id": { "type": "string" }, "waitFor": { "type": "string" }, "waitSeconds": { "type": "number", "description": "The longest to wait (max 240)" } }, "required": ["id"] } } },
        { "type": "function", "function": { "name": "command_stop", "description": "Stop a background command and everything it started (a dev server, a build).", "parameters": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] } } },
        { "type": "function", "function": { "name": "check_project", "description": "Run the project's fastest compile/type check (TypeScript, Rust, Android Gradle, Flutter, Go, .NET, Python syntax - whichever fit) and return only the errors, as file:line: message. Far quicker than a full build to confirm code you just wrote compiles, and the way to find exactly which lines are broken. For a project in a subfolder, pass path.", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "Optional folder to check instead of the workspace root" } } } } },
        { "type": "function", "function": { "name": "git_init", "description": "Initialize a git repository in the workspace root.", "parameters": { "type": "object" } } },
        { "type": "function", "function": { "name": "git_add_all", "description": "Stage all changes in the workspace.", "parameters": { "type": "object" } } },
        { "type": "function", "function": { "name": "git_commit", "description": "Commit staged changes with a message.", "parameters": { "type": "object", "properties": { "message": { "type": "string" } }, "required": ["message"] } } },
        { "type": "function", "function": { "name": "git_status", "description": "Show short git status.", "parameters": { "type": "object" } } },
        { "type": "function", "function": { "name": "remember", "description": "Keep a note for future chats, or remove one. Notes are shown at the start of every chat (see MEMORY). Use it when the user asks you to remember something, states a lasting preference or decision, or you learn a fact about the project that the code does not show. One short line per note; never secrets.", "parameters": { "type": "object", "properties": { "note": { "type": "string", "description": "The note, one short plain line. With action forget: words from the note to remove" }, "scope": { "type": "string", "enum": ["project", "personal"], "description": "project: about this project (default). personal: how the user likes to work, in every project" }, "action": { "type": "string", "enum": ["add", "forget"], "description": "add (default) or forget" } }, "required": ["note"] } } },
        { "type": "function", "function": { "name": "use_skill", "description": "Open one of the user's saved skills (see SKILLS) and get its full instructions, plus the files it comes with. Call it before starting work that matches a skill's description, or when the user's message starts with /skill-name, then follow what it says. To read one of the skill's files (e.g. a reference page its instructions point to), call it again with file.", "parameters": { "type": "object", "properties": { "name": { "type": "string", "description": "The skill's name, e.g. landing-page-ph" }, "file": { "type": "string", "description": "Optional: one of the skill's files to open instead, by its path inside the skill, e.g. references/query-missing-indexes.md" }, "save": { "type": "string", "description": "With file: write that file into the project at this path (e.g. video/motion.js, or a folder such as video/) instead of returning its text - the way to get a kit script or starter onto disk. With file set to a folder of the skill (e.g. assets/), every file in it is saved at once. Never retype a skill file by hand." }, "find": { "type": "string", "description": "motion-video only: look one piece of the kit up by name or words instead of reading for it - a kit function (M.backdrops), template or layout (fan), block, kit file (check-scene.mjs) or section - and get its whole text. An empty string lists every piece in one line each." }, "save_block": { "type": "string", "description": "motion-video only: the folder save-block.mjs wrote (e.g. video/run-1/block-split-title), to keep that block in the user's library for every later film. The app asks the user first." }, "remove_block": { "type": "string", "description": "motion-video only: the name of one of the user's saved blocks to take out of their library. The app asks the user first." } }, "required": ["name"] } } },
        { "type": "function", "function": { "name": "save_skill", "description": "Save a reusable skill for the user: instructions for a kind of task, so later chats do it the same way. Use it only when the user asks to save or make a skill (e.g. 'make a skill from this chat'). Write clear step-by-step instructions and rules learned in this chat, never secrets.", "parameters": { "type": "object", "properties": { "name": { "type": "string", "description": "Short lowercase-hyphen name, e.g. brand-landing-page" }, "description": { "type": "string", "description": "One line: what the skill does and when to use it" }, "instructions": { "type": "string", "description": "The skill's instructions in Markdown" }, "scope": { "type": "string", "enum": ["personal", "project"], "description": "personal: every project (default). project: only this project" } }, "required": ["name", "description", "instructions"] } } },
        { "type": "function", "function": { "name": "ask_user", "description": "Ask the user a question and wait for the answer. Use it only when you cannot proceed sensibly without their decision: something only they can settle, or a step that is hard to undo (deleting or overwriting their work, running something destructive). Check the project first - never ask what a file, a search or the code already answers. Never ask permission for the task they already asked for. Plan mode may ask up to 3 questions before writing the plan; other modes at most 2 per run, and only the one question that unblocks you. Each question shows as a dialog: your options become one-click buttons, the user can also type their own answer, and Skip means 'decide it yourself and say what you assumed'. For a visual choice (layout, colors, style), give each option a preview so the user can see it. Asking the same question twice in a run is never shown again - you get the first answer back. Keep question and option text short and plain.", "parameters": { "type": "object", "properties": { "questions": { "type": "array", "description": "One to three questions, asked in this order", "items": { "type": "object", "properties": { "question": { "type": "string", "description": "The question itself, one plain sentence" }, "header": { "type": "string", "description": "Two or three words naming the choice, shown above the question" }, "why": { "type": "string", "description": "Optional one-liner: why this matters" }, "options": { "type": "array", "description": "Short answer choices with a one-line description each", "items": { "type": "object", "properties": { "label": { "type": "string" }, "description": { "type": "string" }, "recommended": { "type": "boolean", "description": "Mark the choice you would make" }, "preview": { "type": "object", "description": "Optional thing to look at beside this choice - use it when the decision is visual. Give ONE of: colors (the palette), image (a screenshot of this variant you saved in the project) or code (a few lines)", "properties": { "colors": { "type": "array", "items": { "type": "string" }, "description": "CSS hex colors, e.g. [\"#0f172a\", \"#f97316\"]" }, "image": { "type": "string", "description": "Project path of a png, jpg, webp or gif, e.g. shots/layout-a.png" }, "code": { "type": "string", "description": "A short snippet, under 20 lines" } } } }, "required": ["label"] } }, "multiSelect": { "type": "boolean", "description": "True when several answers fit at once" } }, "required": ["question"] } } }, "required": ["questions"] } } },
        { "type": "function", "function": { "name": "task", "description": "Delegate a self-contained subtask to a focused subagent that shares this project and tool set. Use it for a bounded deliverable - one concrete question or chunk of work, not an open-ended study of the project. The subagent returns a short summary. It asks the user only if truly blocked, and any question it asks comes out of this run's own question limit.", "parameters": { "type": "object", "properties": { "description": { "type": "string", "description": "Short 3-6 word label for the subtask" }, "prompt": { "type": "string", "description": "Complete, self-contained instructions for the subagent" } }, "required": ["description", "prompt"] } } },
        { "type": "function", "function": { "name": "pi_run", "description": "Delegate a task to a separate coding agent running on this machine. It has its own tool set plus any installed packages (subagents, web access, MCP, linters). Use it for work that benefits from those tools. The agent runs interactively on the user's screen: when the task turns on a decision only the user can make, write the prompt so it asks a structured question instead of guessing - the question appears as a dialog in the app and waits for the answer. Never write instructions saying it cannot ask. Returns the agent's final text output.", "parameters": { "type": "object", "properties": { "prompt": { "type": "string", "description": "The task for the agent, written as a complete instruction" }, "model": { "type": "string", "description": "Optional model pattern, e.g. provider/model" } }, "required": ["prompt"] } } },
        { "type": "function", "function": { "name": "pi_install", "description": "Install a package from the bundled catalog (5000+ packages) or a git source, deepening what the agent can do. Bare names become npm packages, e.g. pi-web-access becomes npm:pi-web-access. When the user asks to make the agent stronger, these are the most downloaded packages in the catalog: pi-mcp-adapter (MCP servers), pi-web-access (web search, URL and PDF reading), pi-subagents (delegation and multi-agent workflows), pi-lens (LSP diagnostics, linters, type checks), pi-background-tasks (durable background shell tasks), billion-context (context compression), context-mode (sandboxed execution with a knowledge base), @juicesharp/rpiv-todo (a live todo overlay), pi-goal-x (goal planning with progress). Install the ones that fit the task rather than all of them.", "parameters": { "type": "object", "properties": { "source": { "type": "string", "description": "Package name or source, e.g. pi-web-access, npm:pi-lens, git:github.com/user/repo" } }, "required": ["source"] } } },
        { "type": "function", "function": { "name": "pi_list", "description": "Report whether the agent runtime is installed, its version, and the packages currently installed on this machine.", "parameters": { "type": "object" } } },
        { "type": "function", "function": { "name": "browser_open", "description": "Computer use: load a page in the software's own browser window, which the user can watch. Use it when the user asked to open, drive or test a page - not merely because a message contains a URL; read links with the project's files, git or a shell request instead. Do not open pages to test your own work unasked. The pane has its own browser profile, so private or signed-in-only pages show the signed-out view. Pass a project file path such as index.html to preview the project itself, or an http(s) URL. Returns initial page elements and selectors under `page` (pass read: false to omit), so you can often go straight to browser_click or browser_sequence without a separate browser_read.", "parameters": { "type": "object", "properties": { "url": { "type": "string", "description": "Project file path (e.g. index.html) or an http(s) URL" }, "path": { "type": "string", "description": "Project file to preview; alias of url for local files" }, "read": { "type": "boolean", "description": "Attach initial page elements and text under `page` right after opening (default true; pass false to skip)" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after opening, saving a separate browser_screenshot call" } }, "required": [] } } },
        { "type": "function", "function": { "name": "browser_read", "description": "Computer use: list what is on the current page as text - url, title, visible text, every interactive element with a selector you can pass to browser_click or browser_type, and pageErrors: the JavaScript errors, failed promises, console.error calls and failed file loads the page has raised since it loaded. Call this before clicking so you aim at a real element, and after playing through a page to see what broke.", "parameters": { "type": "object", "properties": { "max": { "type": "number", "description": "Maximum number of interactive elements to list (default 120)" } }, "required": [] } } },
        { "type": "function", "function": { "name": "browser_click", "description": "Computer use: click an element in the browser window. The pointer is animated to the target so the user can see where it goes. Prefer a selector returned by browser_read; text also works, and x/y click that exact spot, which is how canvas content is reached. Set clicks 2 for a double click and button right for a right click.", "parameters": { "type": "object", "properties": { "selector": { "type": "string", "description": "CSS selector, e.g. #start or button.play" }, "text": { "type": "string", "description": "Visible text of the element to click, e.g. Start" }, "x": { "type": "number", "description": "Viewport x coordinate when aiming by position" }, "y": { "type": "number", "description": "Viewport y coordinate when aiming by position" }, "button": { "type": "string", "enum": ["left", "right", "middle"], "description": "Mouse button (default left); right opens the page's context menu" }, "clicks": { "type": "number", "description": "1 (default) to 3, for double and triple clicks, e.g. 2 to select a word or open an item" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after clicking" } }, "required": [] } } },
        { "type": "function", "function": { "name": "browser_type", "description": "Computer use: type into the page. Give a selector to target a field, or omit it to type into whatever currently has focus. Each character is dispatched as a real key press so page listeners react.", "parameters": { "type": "object", "properties": { "text": { "type": "string", "description": "Text to type" }, "selector": { "type": "string", "description": "Optional field to focus first" }, "submit": { "type": "boolean", "description": "Press Enter after typing" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after typing" } }, "required": ["text"] } } },
        { "type": "function", "function": { "name": "browser_press", "description": "Computer use: press one key or a shortcut in the browser window, e.g. Enter, Tab, Escape, ArrowDown, a single character, or a combination such as Control+A, Control+C, Shift+Tab or Control+Shift+ArrowLeft.", "parameters": { "type": "object", "properties": { "key": { "type": "string", "description": "Key name such as Enter, Tab, Escape, ArrowUp, Space, or a shortcut joined with + using Control, Shift, Alt or Meta, e.g. Control+A" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after pressing the key" } }, "required": ["key"] } } },
        { "type": "function", "function": { "name": "browser_scroll", "description": "Computer use: scroll the page in the browser window. To show one part of a long page, name it with text (words it shows) or selector: that part is brought to the middle of the window in one step, so there is no guessing a distance and looking again. Without them, dy scrolls by pixels.", "parameters": { "type": "object", "properties": { "text": { "type": "string", "description": "Words the part to show contains, e.g. a heading or a sentence from it" }, "selector": { "type": "string", "description": "CSS selector of the part to show, e.g. #pricing" }, "dy": { "type": "number", "description": "Pixels to scroll down when no text or selector is given; negative scrolls up (default 400)" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after scrolling" } }, "required": [] } } },
        { "type": "function", "function": { "name": "browser_hover", "description": "Computer use: move the pointer over an element without clicking, for menus and tooltips that open on hover. Takes the same selector/text/x-y targets as browser_click.", "parameters": { "type": "object", "properties": { "selector": { "type": "string", "description": "CSS selector, e.g. #menu" }, "text": { "type": "string", "description": "Visible text of the element to hover" }, "x": { "type": "number" }, "y": { "type": "number" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after hovering" } }, "required": [] } } },
        { "type": "function", "function": { "name": "browser_drag", "description": "Computer use: press at one point and release at another, for drag handles, sliders and canvas controls. Name the start with selector/text/x-y and the end with toSelector or toX/toY.", "parameters": { "type": "object", "properties": { "selector": { "type": "string", "description": "Start element selector" }, "text": { "type": "string", "description": "Visible text of the start element" }, "x": { "type": "number", "description": "Start x when aiming by position" }, "y": { "type": "number", "description": "Start y when aiming by position" }, "toSelector": { "type": "string", "description": "End element selector" }, "toX": { "type": "number", "description": "End x coordinate" }, "toY": { "type": "number", "description": "End y coordinate" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after dragging" } }, "required": [] } } },
        { "type": "function", "function": { "name": "browser_upload", "description": "Computer use: put files from this PC into the page's upload control - a photo to post, a document to submit, an avatar to set. Click the control that asks for the file first: the pane swallows the Windows picker, so no dialog opens and the files come from here instead. They land in the page as if chosen by hand, and the page's own change handler carries them on. Paths follow the same rule as the file tools: inside the project, or an absolute path anywhere on the PC. When the page holds several file inputs, name the one to fill with selector. A page that asks for files through the File System Access API cannot be given them - if the call says so, report it plainly rather than trying again.", "parameters": { "type": "object", "properties": { "paths": { "type": "array", "items": { "type": "string" }, "description": "One or more files to attach, e.g. C:\\Users\\Me\\Pictures\\photo.jpg" }, "selector": { "type": "string", "description": "Optional file input to fill, when the page has more than one" } }, "required": ["paths"] } } },
        { "type": "function", "function": { "name": "browser_screenshot", "description": "Computer use: snapshot the software's own browser pane. The image is the live page inside the app exactly as it is now - current scroll position, typed values and running animation included - and it never contains the desktop or other windows. The image is also attached to your conversation as pixels, so look at it directly to judge the result. Use it when a look at the page is wanted. Requires a page to be open first with browser_open.", "parameters": { "type": "object", "properties": { "label": { "type": "string", "description": "Optional short label used in the PNG file name" } }, "required": [] } } },
        { "type": "function", "function": { "name": "browser_sequence", "description": "Computer use: run a short predictable sequence of up to 12 browser actions in one round-trip (click, type, press, scroll, hover, wait) in either the preview pane or Chrome, instead of waiting a model turn per step. Stops cleanly on the first error. Use when selectors, refs or page structure are already known from browser_read (e.g. click tabs, fill fields, scroll and expand items). Clicks and scrolls settle automatically, so omit wait steps unless waiting on a real animation or slow fetch, and pass screenshot: true on the sequence itself instead of making a separate browser_screenshot call.", "parameters": { "type": "object", "properties": { "steps": { "type": "array", "description": "1 to 12 step objects executed in order; each requires action (\"click\", \"type\", \"press\", \"scroll\", \"hover\", \"wait\") plus that action's fields", "items": { "type": "object", "properties": { "action": { "type": "string", "enum": ["click", "type", "press", "scroll", "hover", "wait"] }, "selector": { "type": "string" }, "text": { "type": "string" }, "ref": { "type": "string" }, "x": { "type": "number" }, "y": { "type": "number" }, "button": { "type": "string", "enum": ["left", "right", "middle"] }, "clicks": { "type": "number" }, "submit": { "type": "boolean" }, "key": { "type": "string" }, "dy": { "type": "number" }, "ms": { "type": "number" } }, "required": ["action"] } }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot after the final step completes" } }, "required": ["steps"] } } },
        { "type": "function", "function": { "name": "watch_video", "description": "Watch a video file and see it. Use it whenever the user asks about a video - a clip they attached, a screen recording they named - before answering anything about it. The file is probed, evenly spaced frames are pulled, and the frames are tiled into one contact sheet image that is attached to your conversation as pixels: look at the image itself, and use the returned legend (frame 1 = 0.0s, ...) to quote moments. A long clip is best seen in windows: pass start and end to focus on part of it, then call again for another part. Sheets are cached on disk, so a second look at the same clip and window is instant. Never pull frames by hand with shell commands and never build a page to view them: this tool is the fast path. Needs ffmpeg installed on the PC; when it is missing the result says exactly how to install it.", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "Path to the video (mp4, webm, mov, mkv, avi). A recording may live anywhere on the PC, such as a screen recorder's temp folder." }, "start": { "type": "string", "description": "Optional first moment to show, as seconds (12.5) or a clock reading (1:30)" }, "end": { "type": "string", "description": "Optional last moment, same shapes as start" }, "frames": { "type": "number", "description": "Optional number of frames to sample, 1 to 12 (default 8 for a window up to 30 seconds, otherwise 12)" } }, "required": ["path"] } } },
        { "type": "function", "function": { "name": "view_image", "description": "Look at image files on disk - a still you rendered, a contact sheet, a screenshot saved earlier, a picture the user named. Pass path for one image or paths for up to 12 (shown together as one numbered sheet). PNG and JPEG open directly; other formats need ffmpeg. The picture is attached to your conversation as pixels, so look at the image itself. This is the way to check a render: never open an image with take_screenshot, browser_open or an HTML wrapper page - those render web pages, not files.", "parameters": { "type": "object", "properties": { "path": { "type": "string", "description": "One image file (relative to the project, or absolute)" }, "paths": { "type": "array", "items": { "type": "string" }, "description": "Several image files, shown as one sheet numbered left to right, top to bottom" } }, "required": [] } } },
        { "type": "function", "function": { "name": "take_screenshot", "description": "Capture a PNG into the project. Two targets: a page, or - with full-potential computer use on - the real desktop of this PC. Page: renders the page you name - or the project's own index.html when you name none - in a headless browser, so the image holds the page and nothing else: no desktop, no other windows. Prefer browser_screenshot when the page is already open in the browser window, because that captures the live page exactly as it is right now. If the render comes back as a single flat colour, the live pane is captured instead when one is open. Screen: pass target \"screen\" to photograph the real desktop, which is how you see the PC before every desktop_* call - coordinates are read off that picture. The result names every screen the machine has, where each one sits, and where the pointer is, so a second look is rarely needed; screen \"all\" gives one picture of the whole desk when the screens share one display scaling. Add region to see a close-up of part of the last picture, or window to photograph just one window. The image is attached to your conversation as pixels, so look at the image itself to judge the result; the returned path, width and height name the same file on disk.", "parameters": { "type": "object", "properties": { "target": { "type": "string", "description": "\"page\" (default) or \"screen\" for the desktop of this PC, which needs full-potential computer use" }, "screen": { "type": "string", "description": "Which screen for target screen: \"1\", \"2\", a monitor id, or a name fragment; \"all\" for the whole desk in one picture. Defaults to the main screen." }, "window": { "type": "string", "description": "Photograph just this window instead of a whole screen: part of its title or app name, e.g. \"Chrome\"" }, "region": { "type": "object", "description": "A close-up of this rectangle of the last screen picture, in that picture's own pixels", "properties": { "x": { "type": "number" }, "y": { "type": "number" }, "width": { "type": "number" }, "height": { "type": "number" } }, "required": ["x", "y", "width", "height"] }, "url": { "type": "string", "description": "Optional page to capture: a path inside the project, or an http(s) URL such as http://localhost:5173. Defaults to the project's index.html." }, "label": { "type": "string", "description": "Optional short label used in the PNG file name" }, "delayMs": { "type": "number", "description": "Milliseconds to let the page settle before capturing (default 2500)" }, "width": { "type": "number", "description": "Viewport width in pixels (default 1280) for a page; for target screen it is how wide the picture is (default 1440, never enlarged past the screen's own size; use region for a sharper close-up rather than a wider picture)" }, "height": { "type": "number", "description": "Viewport height in pixels (default 800; raise it for long pages)" } }, "required": [] } } },
        { "type": "function", "function": { "name": "desktop_move", "description": "Full-potential computer use: move the real pointer on this PC. Coordinates are read off the last take_screenshot with target \"screen\" - pass the numbers exactly as they appear in that image, with no arithmetic. Use it to rest over menus, tooltips and handles before clicking. The result names what is in front and which screen the pointer is on.", "parameters": { "type": "object", "properties": { "x": { "type": "number", "description": "x in the last screen picture's pixels" }, "y": { "type": "number", "description": "y in the last screen picture's pixels" } }, "required": ["x", "y"] } } },
        { "type": "function", "function": { "name": "desktop_click", "description": "Full-potential computer use: click on this PC. FASTEST: name the control with element (\"Save\", \"File\", \"Search\") - it is pressed through the window's own accessibility, with no screenshot and no coordinates, even behind other windows; add window to pick the app, role when two controls share a name. Otherwise click with the real mouse at a point: it moves there first, so the user watches the pointer travel. Look with take_screenshot target \"screen\" again after a click that changes the screen, or pass screenshot: true to attach the new picture in this same step. The result says whether the screen changed afterwards (screenChanged): false means nothing visibly happened yet, so never click the same spot again without looking. The software's own window is off limits and a point over it is refused.", "parameters": { "type": "object", "properties": { "element": { "type": "string", "description": "Name of the button, menu item, tab, link, checkbox or list item to press, as desktop_find lists it or as its label reads. No screenshot needed." }, "window": { "type": "string", "description": "With element: the window to look in (part of its title or app). Defaults to the window in front." }, "role": { "type": "string", "description": "With element: narrow to one kind of control, e.g. \"button\", \"menuitem\", \"tab\", \"edit\"" }, "x": { "type": "number", "description": "x in the last screen picture's pixels; omit to click where the pointer already is" }, "y": { "type": "number", "description": "y in the last screen picture's pixels" }, "button": { "type": "string", "description": "\"left\" (default), \"right\" or \"middle\"" }, "clicks": { "type": "number", "description": "1 (default) to 3, for double and triple clicks" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after clicking, saving a separate take_screenshot call" } }, "required": [] } } },
        { "type": "function", "function": { "name": "desktop_drag", "description": "Full-potential computer use: press the mouse at one point and release at another - sliders, window edges, selecting text, drag-and-drop between windows, Paint shapes. Hold time is the travel time, so give it longer for a slow drag. Pass screenshot: true to attach the updated picture in the same step.", "parameters": { "type": "object", "properties": { "fromX": { "type": "number" }, "fromY": { "type": "number" }, "toX": { "type": "number" }, "toY": { "type": "number" }, "durationMs": { "type": "number", "description": "How long the press takes to travel, 150 to 4000 (default 600)" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after dragging" } }, "required": ["fromX", "fromY", "toX", "toY"] } } },
        { "type": "function", "function": { "name": "desktop_draw", "description": "Full-potential computer use: paint one whole brush stroke in a single call - the mouse presses at the first point, glides through every point in order, and releases. This is the fast way to draw or paint anything: pass the outline or curve as its points instead of moving point by point, so a whole shape takes a handful of calls. Points are read off the last screen picture's pixels. The result says whether the picture changed. Pass screenshot: true to attach the updated picture in the same step.", "parameters": { "type": "object", "properties": { "points": { "type": "array", "description": "The points the stroke passes through, in order, each as [x, y] or {\"x\": .., \"y\": ..}", "items": { "type": "array", "items": { "type": "number" } } }, "durationMs": { "type": "number", "description": "How long the whole stroke takes, 120 to 6000; the default comes from its length" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after drawing" } }, "required": ["points"] } } },
        { "type": "function", "function": { "name": "desktop_scroll", "description": "Full-potential computer use: turn the real wheel over the window under the pointer. It moves to x/y first when they are given, then scrolls.", "parameters": { "type": "object", "properties": { "x": { "type": "number", "description": "Optional point to scroll over, in the last screen picture's pixels" }, "y": { "type": "number" }, "amount": { "type": "number", "description": "Wheel notches, positive scrolls down, negative up (default 3)" }, "horizontal": { "type": "boolean", "description": "Scroll sideways instead: positive goes right" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after scrolling" } }, "required": [] } } },
        { "type": "function", "function": { "name": "desktop_type", "description": "Full-potential computer use: type text on the real keyboard into whatever window has focus. It is literal typing, not a shortcut: for shortcuts use desktop_keys. FASTEST: name the field with element (\"Search\", \"File name\", \"To\") and it is filled directly - no click, no screenshot; a plain field's old text is replaced, an editor or document is typed into at its caret. Without element, click the field first so focus is where the text should land.", "parameters": { "type": "object", "properties": { "element": { "type": "string", "description": "Name of the field to fill, as desktop_find lists it or as its label reads" }, "window": { "type": "string", "description": "With element: the window to look in. Defaults to the window in front." }, "role": { "type": "string", "description": "With element: narrow to one kind of control, e.g. \"edit\" or \"combobox\"" }, "text": { "type": "string", "description": "The exact text to type; a newline presses Enter" }, "submit": { "type": "boolean", "description": "Press Enter after typing" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after typing" } }, "required": ["text"] } } },
        { "type": "function", "function": { "name": "desktop_keys", "description": "Full-potential computer use: press a key or a combination on the real keyboard, e.g. \"ctrl+s\", \"alt+tab\", \"enter\", [\"ctrl\", \"shift\", \"t\"]. Use it for shortcuts, and after clicking into the window that should receive them. The result reports whether the screen changed, so a key that did nothing is visible at once.", "parameters": { "type": "object", "properties": { "keys": { "description": "A combination as text (\"ctrl+s\") or a list of keys ([\"alt\", \"tab\"])", "oneOf": [ { "type": "string" }, { "type": "array", "items": { "type": "string" } } ] }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot right after pressing keys" } }, "required": ["keys"] } } },
        { "type": "function", "function": { "name": "desktop_screens", "description": "Full-potential computer use: list this PC's screens - the number to pass as screen, each screen's name, its size and where it sits on the desk, and which one is the main screen. Use it to know how many monitors the machine has before naming one, instead of guessing. size is the logical desktop; pixels is what a screen recording of that monitor actually comes out as, which differs on a display set to 125% or 150% - read pixels when planning a recording.", "parameters": { "type": "object", "properties": {} } } },
        { "type": "function", "function": { "name": "desktop_windows", "description": "Full-potential computer use: list the windows that are open - title, app, which screen each one is on, whether it is minimized or in front. This is how you find the window the user is talking about by name, instead of hunting the taskbar with the mouse.", "parameters": { "type": "object", "properties": {} } } },
        { "type": "function", "function": { "name": "desktop_focus", "description": "Full-potential computer use: bring a window to the front by name - part of its title or its app, e.g. \"chrome\", \"excel\", \"Notepad\". It restores the window if it is minimized and raises it above the others, and the result names what ended up in front. Add maximize: true to fill the screen with it - a window that fills the screen is the easiest thing to click in. This is the fast path to a window that is already open: never hunt for it with alt-tab, taskbar clicks or minimize-all.", "parameters": { "type": "object", "properties": { "window": { "type": "string", "description": "Part of the window title or the app name, e.g. \"chrome\" or \"Untitled - Notepad\"" }, "maximize": { "type": "boolean", "description": "Also maximize the window, so the whole screen is the app (default false)" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot of the focused window" } }, "required": ["window"] } } },
        { "type": "function", "function": { "name": "desktop_launch", "description": "Full-potential computer use: open a program, file, folder or web address the way the Windows Run box does - \"notepad\", \"chrome\", \"explorer\", a full path, or an https link. Its window opens maximized by default (maximize: false keeps the app's own size), and if the program was already running its existing window is brought to the front instead (pass newWindow: true to force a fresh copy). It reports the window's real title, size, state and screen, so the next call can act on the actual window instead of looking for it.", "parameters": { "type": "object", "properties": { "target": { "type": "string", "description": "Program, file, folder or web address to open, e.g. \"chrome\", \"C:\\\\Users\\\\me\\\\notes.txt\", \"https://example.com\"" }, "wait": { "type": "boolean", "description": "Wait for its window (default true)" }, "waitMs": { "type": "number", "description": "How long to wait for the window, up to 6000 (default 2500)" }, "maximize": { "type": "boolean", "description": "Fill the screen with the window it opens (default true)" }, "newWindow": { "type": "boolean", "description": "Open a fresh window even if this app is already running (default false)" }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot once the window appears" } }, "required": ["target"] } } },
        { "type": "function", "function": { "name": "desktop_wait", "description": "Full-potential computer use: wait for something instead of looking again and again. ms pauses that long; window waits until a window matching that name is open or comes to the front; change: true waits until the screen you last looked at actually changes. The result says honestly whether it happened, so nothing is guessed.", "parameters": { "type": "object", "properties": { "ms": { "type": "number", "description": "Wait this many milliseconds (up to 10000) and come back" }, "window": { "type": "string", "description": "Wait until a window matching this name is open or in front" }, "change": { "type": "boolean", "description": "Wait until the screen you last looked at changes" }, "timeoutMs": { "type": "number", "description": "How long to wait for window or change, up to 15000 (default 5000)" } }, "required": [] } } },
        { "type": "function", "function": { "name": "desktop_find", "description": "Full-potential computer use: list the buttons, menus, tabs, links and fields a window holds, by name and kind - the screen in words, at a fraction of a screenshot's cost and time. Use it before taking a screenshot: then press a control with desktop_click element and fill a field with desktop_type element. When a screen picture was taken, each control also carries its point in that picture. An empty list means a canvas, game or custom-drawn app: look with take_screenshot instead.", "parameters": { "type": "object", "properties": { "window": { "type": "string", "description": "The window to read (part of its title or app). Defaults to the window in front." }, "name": { "type": "string", "description": "Only controls whose name matches this" }, "role": { "type": "string", "description": "Only this kind of control, e.g. \"button\", \"menuitem\", \"edit\", \"tab\", \"link\"" }, "limit": { "type": "number", "description": "How many to list, 1 to 300 (default 80)" } }, "required": [] } } },
        { "type": "function", "function": { "name": "desktop_sequence", "description": "Full-potential computer use: run a short predictable sequence of up to 12 desktop actions (wait steps do not count) in one round-trip (focus, launch, click, drag, draw, type, keys, scroll, move, wait) instead of waiting a model turn per step. Stops cleanly on the first error. Use for known UIA controls (element), drag/draw strokes, or keyboard shortcuts (focus + click + type + submit); never guess blind coordinates across multiple steps.", "parameters": { "type": "object", "properties": { "steps": { "type": "array", "description": "Step objects executed in order: up to 12 actions plus wait steps, 24 in all; each requires action (\"focus\", \"launch\", \"click\", \"drag\", \"draw\", \"type\", \"keys\", \"scroll\", \"move\", \"wait\") plus that action's fields", "items": { "type": "object", "properties": { "action": { "type": "string", "enum": ["focus", "launch", "click", "drag", "draw", "type", "keys", "scroll", "move", "wait"] }, "window": { "type": "string" }, "target": { "type": "string" }, "element": { "type": "string" }, "role": { "type": "string" }, "text": { "type": "string" }, "submit": { "type": "boolean" }, "keys": { "oneOf": [ { "type": "string" }, { "type": "array", "items": { "type": "string" } } ] }, "x": { "type": "number" }, "y": { "type": "number" }, "fromX": { "type": "number" }, "fromY": { "type": "number" }, "toX": { "type": "number" }, "toY": { "type": "number" }, "durationMs": { "type": "number" }, "points": { "type": "array", "items": { "type": "array", "items": { "type": "number" } } }, "button": { "type": "string" }, "clicks": { "type": "number" }, "amount": { "type": "number" }, "horizontal": { "type": "boolean" }, "maximize": { "type": "boolean" }, "wait": { "type": "boolean" }, "waitMs": { "type": "number" }, "ms": { "type": "number" }, "change": { "type": "boolean" }, "timeoutMs": { "type": "number" } }, "required": ["action"] } }, "screenshot": { "type": "boolean", "description": "Capture and attach a fresh screenshot after the final step completes" }, "window": { "type": "string", "description": "With screenshot: true, optional window to capture instead of the active screen" }, "screen": { "type": "string", "description": "With screenshot: true, optional screen number or \"all\" to capture" } }, "required": ["steps"] } } },
        { "type": "function", "function": { "name": "done", "description": "Finish the task. Write the summary in the shape your instructions give for this kind of run - a change you made, a plan, an answer, or a report back to the agent that delegated to you - in plain words, and say plainly anything you could not check.", "parameters": { "type": "object", "properties": { "summary": { "type": "string" } }, "required": ["summary"] } } }
    ]);
    if let Some(items) = tools.as_array_mut() {
        items.push(crate::websearch::schema());
        items.push(crate::plan::schema());
        // The browser tools can also drive the user's own Chrome.
        crate::chrome::extend_schemas(items);
        // Image and video generation, only for an account the server allows.
        if crate::media::enabled() {
            items.extend(crate::media::schemas());
        }
        // The Device tab's phones, only once the user let the AI use them.
        if crate::device::ai_allowed() {
            items.extend(crate::device::tool_schemas());
        }
    }
    describe_for_this_system(&mut tools);
    tools
}

/// One tool's schema, taken from the same list workspace runs get so the two
/// can never drift. Used to offer a tool outside a project.
/// On macOS and Linux the run_command description speaks of their shell, not
/// PowerShell.
fn describe_for_this_system(tools: &mut Value) {
    let (shell, commands) = if cfg!(target_os = "macos") {
        ("zsh (the Mac's Terminal)", "macOS commands (ls, open, brew, python3)")
    } else if cfg!(target_os = "linux") {
        (
            "the user's own login shell (usually bash)",
            "Linux commands (ls, xdg-open, python3, the distro's package manager such as apt)",
        )
    } else {
        return;
    };
    if let Some(items) = tools.as_array_mut() {
        for item in items {
            match item.pointer("/function/name").and_then(Value::as_str) {
                Some("run_command") => {
                    item["function"]["description"] = Value::String(format!(
                        "Run a shell command with {shell} in the workspace directory, with the user's PATH (Homebrew, nvm, pyenv). Streams output to Console. Never run `expo start` / `npx expo start` for an Expo (React Native) app: the app's own Run on phone button in the top bar starts it and shows the QR code for Expo Go - when the user wants to see the app on their phone, tell them to click Run on phone. Use {commands}; paths use forward slashes. Native tools like git write progress to stderr, which can look like a failure - check the real result before retrying. Commands are stopped after five minutes unless timeoutSecs asks for longer (up to 3600) - give a long render or suite the minutes it needs instead of pushing it to the background. A dev server or a watcher never ends, so it goes in the background: set background true, optionally with waitFor (text that means it is ready, e.g. \"Local:\"). It returns an id at once and keeps running; read it with command_output and end it with command_stop."
                    ));
                }
                Some("desktop_keys") => {
                    let (combo, list_combo) = if cfg!(target_os = "macos") {
                        ("cmd+s\", \"cmd+tab\", \"enter", "[\"cmd\", \"shift\", \"3\"]")
                    } else {
                        ("ctrl+s\", \"alt+tab\", \"enter", "[\"ctrl\", \"shift\", \"t\"]")
                    };
                    item["function"]["description"] = Value::String(format!(
                        "Full-potential computer use: press a key or a combination on the real keyboard, e.g. \"{combo}\", {list_combo}. Use it for shortcuts, and after clicking into the window that should receive them. The result reports whether the screen changed, so a key that did nothing is visible at once."
                    ));
                    if cfg!(target_os = "macos") {
                        item["function"]["parameters"]["properties"]["keys"]["description"] = Value::String(
                            "A combination as text (\"cmd+s\") or a list of keys ([\"cmd\", \"tab\"])".into(),
                        );
                    }
                }
                Some("desktop_focus") => {
                    let examples = if cfg!(target_os = "macos") {
                        "\"chrome\", \"Finder\", \"TextEdit\""
                    } else {
                        "\"chrome\", \"firefox\", \"Files\""
                    };
                    item["function"]["description"] = Value::String(format!(
                        "Full-potential computer use: bring a window to the front by name - part of its title or its app, e.g. {examples}. It restores the window if it is minimized and raises it above the others, and the result names what ended up in front. Add maximize: true to fill the screen with it - a window that fills the screen is the easiest thing to click in. This is the fast path to a window that is already open: never hunt for it with shortcuts, dock/panel clicks or minimize-all."
                    ));
                    item["function"]["parameters"]["properties"]["window"]["description"] = Value::String(format!(
                        "Part of the window title or the app name, e.g. {examples}"
                    ));
                }
                Some("desktop_launch") => {
                    let examples = if cfg!(target_os = "macos") {
                        "\"safari\", \"chrome\", \"/Users/me/notes.txt\", \"https://example.com\""
                    } else {
                        "\"firefox\", \"files\", \"/home/me/notes.txt\", \"https://example.com\""
                    };
                    item["function"]["description"] = Value::String(format!(
                        "Full-potential computer use: open a program, file, folder or web address by name or path - {examples}. Its window opens maximized by default (maximize: false keeps the app's own size), and if the program was already running its existing window is brought to the front instead (pass newWindow: true to force a fresh copy). It reports the window's real title, size, state and screen, so the next call can act on the actual window instead of looking for it."
                    ));
                    item["function"]["parameters"]["properties"]["target"]["description"] = Value::String(format!(
                        "Program, file, folder or web address to open, e.g. {examples}"
                    ));
                }
                _ => {}
            }
        }
    }
}

/// `request_full_power`: offered only while computer use is limited to the
/// preview window (see `agent::tools_for_workspace`). The call itself changes
/// nothing - the app sees it and shows the "Activate software's full power"
/// popup, and the answer tells the model to stop and say so.
pub fn full_power_schema() -> Value {
    json!({ "type": "function", "function": { "name": "request_full_power", "description": "Ask the user to activate the software's full power. Computer use is limited to the preview window right now, so this PC's own browser (with the user's logins), its apps, its desktop and its files outside the project are out of reach. Call this once, before anything else, when the user asks for something that needs them - for example working in one of their own online accounts, operating another app, or doing something on the desktop. The app shows the user a popup to turn it on. Do not call it for work your own tools or the preview window can do.", "parameters": { "type": "object", "properties": { "reason": { "type": "string", "description": "What you need to do outside the software, in a few plain words, e.g. \"create an API key in your GitHub account\"" } }, "required": ["reason"] } } })
}

/// The answer to `request_full_power`: the popup is up, so the turn ends with
/// a short word to the user and the work continues once they activate it.
pub fn full_power_requested(args: &Value) -> Value {
    let reason = args
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("work outside the software");
    json!({
        "shown": true,
        "reason": reason,
        "next": "The popup asking the user to activate the software's full power is on their screen now. End your turn here: in one or two short sentences, say this needs full power because it happens outside the software, and that once they activate it you will carry on with it automatically. Do not try the task another way and do not call this again for the same request."
    })
}

pub fn schema_for(name: &str) -> Option<Value> {
    tool_schemas()
        .as_array()?
        .iter()
        .find(|item| item.pointer("/function/name").and_then(Value::as_str) == Some(name))
        .cloned()
}

/// The Chat side's own four tools (see `agent::CHAT_TOOLS`), kept out of
/// `tool_schemas` so a Code run never sees them.
pub fn chat_schemas() -> Vec<Value> {
    use crate::chat_files::{FIND_DEPTH, FIND_MAX, FIND_SECS, LIST_MAX};
    use crate::documents::PAGE_CHARS;
    let tool = |name: &str, description: String, properties: Value, required: &[&str]| {
        json!({ "type": "function", "function": { "name": name, "description": description, "parameters": { "type": "object", "properties": properties, "required": required } } })
    };
    let offset = json!({ "type": "number", "description": format!("Where to go on: 0 (default) for the start, then raise it by {PAGE_CHARS} while more is above 0") });
    let path_note = "A path that is not absolute starts at the user's home folder, and ~ is the home folder.";
    vec![
        tool(
            "read_page",
            format!("Read one public web page, or a PDF on the web, as text: its title and readable text, up to {PAGE_CHARS} characters per call; more says how many characters are left. Use it after web_search to read the best pages before answering. Only http and https addresses on the public internet open."),
            json!({ "url": { "type": "string", "description": "The page's full address, starting with http:// or https://" }, "offset": offset }),
            &["url"],
        ),
        tool(
            "read_document",
            format!("Read a file on this PC: a PDF (both text PDFs and scanned picture PDFs), Word (.docx), Excel (.xlsx, each sheet as rows), PowerPoint (.pptx), or plain text, code, CSV, JSON, Markdown and logs. Text files return up to {PAGE_CHARS} characters per call; more says how many characters are left. Scanned PDFs automatically return up to {} page images per call so you can read them directly (pass page to view later pages, or to inspect charts, forms or diagrams on any PDF page). Files over 50 MB and old .doc, .xls and .ppt files can't be read. {path_note}", crate::documents::MAX_PDF_PAGES),
            json!({
                "path": { "type": "string", "description": "The file to read" },
                "offset": offset,
                "page": { "type": "number", "description": format!("Optional 1-based PDF page number to view as images (up to {} pages per call). Use this to continue through a scanned PDF (pass next_page) or to inspect visual pages in any PDF.", crate::documents::MAX_PDF_PAGES) }
            }),
            &["path"],
        ),
        tool(
            "list_folder",
            format!("List a folder on this PC: each entry's name, kind (folder, file or link), size and date, folders first, at most {LIST_MAX} entries; more says how many were left out. {path_note}"),
            json!({ "path": { "type": "string", "description": "The folder to list" } }),
            &["path"],
        ),
        tool(
            "find_files",
            format!("Find files on this PC by name, ignoring case: plain text matches anywhere in the name, and * stands for any run of characters (*.pdf). Searches Desktop, Documents, Downloads and Pictures, or only the folder you name, up to {FIND_DEPTH} folders deep and for at most {FIND_SECS} seconds. Returns up to {FIND_MAX} matches, newest first, with path, size and date; more says how many were left out, and cut_short means time ran out before the search finished. {path_note}"),
            json!({ "name": { "type": "string", "description": "The file name, or part of it" }, "folder": { "type": "string", "description": "Optional folder to search instead of the everyday ones" } }),
            &["name"],
        ),
    ]
}

/// Where a Chat tool's path points: `~` is the home folder, and a path that is
/// not absolute starts there. The one resolver for both the check before a
/// Chat step (`agent::chat_step_verdict`) and the tools themselves, so what
/// is judged is what is opened.
pub(crate) fn chat_path(raw: &str, home: &Path) -> PathBuf {
    let raw = raw.trim();
    match raw.strip_prefix('~').filter(|rest| rest.is_empty() || rest.starts_with(['/', '\\'])) {
        Some(rest) => home.join(rest.trim_start_matches(['/', '\\'])),
        None => home.join(raw),
    }
}

/// `read_document`, `list_folder` and `find_files`. Each path is resolved with
/// `chat_path` and judged by `blocked` here as well, whatever was checked
/// before the step: `list_folder` and `find_files` judge what they are given,
/// and the document reader is judged below.
fn chat_file_tool(ctx: &ToolRunContext, name: &str, args: &Value) -> Result<Value> {
    use crate::chat_guard::{blocked, Places};
    // Without the app there is no list of blocked places, so nothing opens.
    let Some(app) = ctx.app.as_ref() else {
        bail!("This needs the desktop app.");
    };
    let places = Places::for_this_pc(app);
    let path = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .filter(|raw| !raw.trim().is_empty())
            .map(|raw| chat_path(raw, &places.home))
    };
    match name {
        "read_document" => {
            let path = path("path").ok_or_else(|| anyhow!("Name the file to read."))?;
            if let Some(why) = blocked(&path, &places) {
                bail!("{}", crate::chat_files::refused(why));
            }
            let offset = arg_u64(args, "offset").unwrap_or(0) as usize;
            let page = arg_u64(args, "page").and_then(|n| u32::try_from(n).ok()).filter(|&n| n >= 1);
            if let Some(start_page) = page {
                let pages = crate::documents::read_pdf_pages(&path, start_page)
                    .map_err(|error| anyhow!(error))?;
                return Ok(pdf_pages_tool_json(&path, &pages, false, None));
            }
            match crate::documents::read_document(&path, offset) {
                Ok(doc) => {
                    if doc.kind == "pdf" && offset == 0 && crate::documents::looks_like_scanned_text(&doc.text) {
                        if let Ok(pages) = crate::documents::read_pdf_pages(&path, 1) {
                            return Ok(pdf_pages_tool_json(&path, &pages, true, Some(&doc.text)));
                        }
                    }
                    Ok(json!({ "path": display_path(&path), "kind": doc.kind, "text": doc.text, "offset": doc.offset, "more": doc.more }))
                }
                Err(error) if error == crate::documents::SCANNED => {
                    let pages = crate::documents::read_pdf_pages(&path, 1)
                        .map_err(|render_err| anyhow!(render_err))?;
                    Ok(pdf_pages_tool_json(&path, &pages, true, None))
                }
                Err(error) => Err(anyhow!(error)),
            }
        }
        "list_folder" => {
            let path = path("path").ok_or_else(|| anyhow!("Name the folder to list."))?;
            crate::chat_files::list_folder(&path, &places).map_err(|error| anyhow!(error))
        }
        _ => {
            // The everyday folders without the blocked ones, so one moved where the guard
            // shuts it does not refuse the whole search; a folder the model names stands alone.
            let folders = match path("folder") {
                Some(folder) => vec![folder],
                None => crate::chat_files::default_folders().into_iter().filter(|folder| blocked(folder, &places).is_none()).collect(),
            };
            let name = args.get("name").and_then(Value::as_str).unwrap_or_default();
            crate::chat_files::find_files(name, &folders, &places, &ctx.cancel).map_err(|error| anyhow!(error))
        }
    }
}

/// Format rendered scanned/visual PDF pages as a `read_document` result whose
/// `images` array `agent::image_message` attaches directly into the conversation.
fn pdf_pages_tool_json(
    path: &Path,
    pages: &crate::documents::PdfPages,
    scanned: bool,
    extra_text: Option<&str>,
) -> Value {
    let shown = if pages.start_page == pages.end_page {
        format!("page {}", pages.start_page)
    } else {
        format!("pages {}-{}", pages.start_page, pages.end_page)
    };
    let next_page = (pages.end_page < pages.total_pages).then_some(pages.end_page + 1);
    let more_hint = match next_page {
        Some(next) => format!(" Call read_document again with page: {next} to view the next pages."),
        None => String::new(),
    };
    let lead = if scanned {
        "This PDF appears to be scanned (no selectable text), so "
    } else {
        "Rendered "
    };
    let verb = if pages.images.len() == 1 { "is" } else { "are" };
    let attach_note = format!(
        "{lead}{shown} of {} from \"{}\" {verb} attached as images in page order. Read all visible text, numbers, tables, stamps and handwriting directly from the images.{more_hint}",
        pages.total_pages,
        display_path(path)
    );
    let mut out = json!({
        "path": display_path(path),
        "kind": "pdf-pages",
        "scanned": scanned,
        "page": pages.start_page,
        "end_page": pages.end_page,
        "total_pages": pages.total_pages,
        "images": pages.images,
        "attachNote": attach_note,
    });
    if let Some(next) = next_page {
        out["next_page"] = json!(next);
    }
    if let Some(text) = extra_text.map(str::trim).filter(|t| !t.is_empty()) {
        out["text"] = json!(text);
    }
    out
}

/// Just the hands, for a chat with no project open: full-potential computer
/// use reaches the whole PC, so it does not need a folder to stand on.
pub fn desktop_schemas() -> Vec<Value> {
    tool_schemas()
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter(|item| {
                    item.pointer("/function/name")
                        .and_then(Value::as_str)
                        .map(|name| name.starts_with("desktop_"))
                        .unwrap_or(false)
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Deserialize)]
pub struct ToolInvocation {
    pub name: String,
    pub arguments: Value,
}

/// Render a path for the UI. Canonicalising on Windows yields an extended-length
/// `\\?\C:\...` prefix that is pure noise in tool cards.
pub(crate) fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

/// Expand a leading `~` to the user's home directory.
fn expand_home(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .unwrap_or_else(|_| ".".into());
        return PathBuf::from(home).join(rest).to_string_lossy().into_owned();
    }
    raw.to_string()
}

/// Build the absolute candidate for `raw`, canonicalising the deepest existing
/// ancestor so `..` segments resolve even when the leaf does not exist yet.
fn resolve_candidate(base: &Path, raw: &str) -> Result<PathBuf> {
    let expanded = expand_home(raw);
    let candidate = if Path::new(&expanded).is_absolute() {
        PathBuf::from(&expanded)
    } else {
        base.join(expanded)
    };

    if let Some(resolved) = resolve_deepest(&candidate) {
        return Ok(resolved);
    }
    // Nothing on the way up resolves and a `..` is in the way - a path through
    // a folder that does not exist (`nope/../../x`) cannot be resolved by the
    // system on macOS and Linux. As written it would pass for being inside the
    // project (paths are compared by name), so say where it lands once its
    // folders are made, and resolve that.
    let collapsed = collapse_dots(&candidate);
    Ok(resolve_deepest(&collapsed).unwrap_or(collapsed))
}

/// `path` with its deepest existing ancestor canonicalised and the rest put back
/// as written; None when the walk up ends at a `..` or at a root that cannot be
/// resolved.
fn resolve_deepest(path: &Path) -> Option<PathBuf> {
    let mut existing: &Path = path;
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match fs::canonicalize(existing) {
            Ok(mut resolved) => {
                for part in tail.iter().rev() {
                    resolved.push(part);
                }
                return Some(resolved);
            }
            Err(_) => match (existing.parent(), existing.file_name()) {
                (Some(parent), Some(name)) => {
                    tail.push(name.to_os_string());
                    existing = parent;
                }
                _ => return None,
            },
        }
    }
}

/// `path` with `.` and `..` collapsed by name alone, never above the root. Only
/// for a part of a path that does not exist yet: nothing there can be a link,
/// so this is where a write lands once its folders are made.
fn collapse_dots(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() && !out.has_root() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolve a tool path against the workspace base.
///
/// Sandboxed mode refuses anything outside the base. Full mode ("yolo") accepts
/// absolute paths and `..` anywhere on the machine.
pub fn resolve_path(base: &Path, raw: &str, unrestricted: bool) -> Result<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        bail!("path is empty");
    }
    let resolved = resolve_candidate(base, raw)?;
    if !unrestricted {
        let canonical_base = fs::canonicalize(base)
            .map_err(|e| anyhow!("workspace root not readable: {e}"))?;
        if !resolved.starts_with(&canonical_base) {
            bail!(
                "path escapes the workspace root"
            );
        }
    }
    Ok(resolved)
}

/// Read up to `cap` bytes, reporting whether the file was longer.
fn read_text(path: &Path, cap: usize) -> Result<(String, bool)> {
    let mut file = fs::File::open(path).with_context(|| format!("open {}", display_path(path)))?;
    let mut buf = Vec::new();
    file.by_ref()
        .take(cap as u64 + 1)
        .read_to_end(&mut buf)
        .with_context(|| format!("read {}", display_path(path)))?;
    let truncated = buf.len() > cap;
    if truncated {
        buf.truncate(cap);
    }
    Ok((String::from_utf8_lossy(&buf).into_owned(), truncated))
}

/// Where the text nearly matched, so a failed edit teaches the model something
/// instead of costing another blind attempt. Returns an empty string when there
/// is nothing useful to point at, leaving the bare error intact.
fn nearest_hint(text: &str, old: &str) -> String {
    const HINT_CHARS: usize = 120;
    let shorten = |line: &str| -> String {
        let trimmed = line.trim();
        let mut out: String = trimmed.chars().take(HINT_CHARS).collect();
        if trimmed.chars().count() > HINT_CHARS {
            out.push('…');
        }
        out
    };
    let first = match old.lines().find(|line| !line.trim().is_empty()) {
        Some(line) => line.trim(),
        None => return String::new(),
    };
    if let Some((at, line)) = text
        .lines()
        .enumerate()
        .find(|(_, line)| line.trim() == first)
    {
        return format!(
            ". Line {} holds the same text apart from surrounding whitespace: \"{}\"",
            at + 1,
            shorten(line)
        );
    }
    // A shortened prefix still finds a line whose value or indentation drifted.
    for length in [16usize, 12, 8, 5] {
        let needle: String = first.chars().take(length).collect();
        if needle.trim().chars().count() < 4 {
            continue;
        }
        if let Some((at, line)) = text
            .lines()
            .enumerate()
            .find(|(_, line)| line.trim().starts_with(needle.as_str()))
        {
            return format!(
                ". The closest line is {}: \"{}\"",
                at + 1,
                shorten(line)
            );
        }
    }
    String::new()
}

fn copy_recursive(from: &Path, to: &Path) -> Result<()> {
    if from.is_dir() {
        fs::create_dir_all(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_recursive(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(from, to)?;
        Ok(())
    }
}

/// Refuse a copy or move whose destination sits inside its source. The copy
/// creates the destination first and then walks the source, so a destination
/// inside it would be enumerated and copied into itself, nesting until the
/// path limit stops it and the disk fills.
fn refuse_nested_destination(from: &Path, to: &Path) -> Result<()> {
    let clean = |path: &Path| {
        let text = path.to_string_lossy().into_owned();
        if cfg!(windows) {
            text.to_ascii_lowercase()
        } else {
            text
        }
    };
    let source = clean(from);
    let destination = clean(to);
    let inside = destination == source
        || destination.starts_with(&format!("{source}\\"))
        || destination.starts_with(&format!("{source}/"));
    if inside {
        bail!(
            "the destination {} is inside the source {}, so the copy would nest into itself. \
             Pick a destination outside it.",
            display_path(to),
            display_path(from)
        );
    }
    Ok(())
}

fn remove_any(path: &Path) -> Result<()> {
    if path.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

/// Which shared thing a tool drives, if any: the pane's one browser, the
/// user's Chrome, or the PC's one mouse and keyboard. Chats take turns at
/// those; see `crate::lease`.
fn shared_hands(name: &str, args: &Value) -> Option<crate::lease::Kind> {
    if name.starts_with("browser_") {
        return Some(if crate::chrome::wanted(args) {
            crate::lease::Kind::Chrome
        } else {
            crate::lease::Kind::Browser
        });
    }
    if name.starts_with("desktop_") || looks_at_screen(name, args) {
        return Some(crate::lease::Kind::Desktop);
    }
    None
}

/// Non-desktop read/verify/shell tools that routinely run mid-desktop-session
/// (updating the checklist, inspecting a screenshot or verifying a saved file)
/// and must not pop the app window back on top and steal keyboard focus.
fn keeps_desktop_engaged(name: &str) -> bool {
    matches!(
        name,
        "update_plan"
            | "view_image"
            | "read_file"
            | "glob"
            | "grep"
            | "list_dir"
            | "list_folder"
            | "find_files"
            | "run_command"
    )
}

pub fn execute_tool(ctx: &ToolRunContext, invocation: &ToolInvocation) -> Result<Value> {
    if ctx.cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    // A chat reaching for the browser or the PC waits its turn first, so two
    // chats never click into each other's work.
    let kind = shared_hands(invocation.name.trim(), &invocation.arguments);
    let turn = match kind {
        Some(kind) => Some(crate::lease::acquire(kind, &ctx.session_id, &ctx.cancel)?),
        None => None,
    };
    if let (Some(turn), Some(app)) = (&turn, ctx.app.as_ref()) {
        if turn.fresh && kind == Some(crate::lease::Kind::Browser) {
            // The browser changed hands: this chat's own tab comes to the
            // front, and the page view follows it, before anything is done.
            let _ = crate::browser::request_within(
                app,
                &ctx.session_id,
                "claim",
                json!({}),
                &ctx.cancel,
                std::time::Duration::from_secs(10),
            );
        }
    }
    let outcome = execute_tool_inner(ctx, invocation);
    // A call that does not drive the PC hands the machine straight back.
    //
    // The wheel used to be held for the whole run once any desktop action had
    // taken it: a run that clicked once and then spent ten minutes editing
    // files kept the frame over every screen and the real cursor hidden for all
    // of it, so the takeover read as "the AI is on your PC" while it was doing
    // nothing of the sort. Taking it again is one `engage()` away - the next
    // desktop action does exactly that - so the sign now means what it says.
    //
    // Released on the failing path too: a call Windows refused is still a call
    // that is not driving the PC.
    if kind.is_none() && !keeps_desktop_engaged(invocation.name.trim()) {
        if let Some(app) = ctx.app.as_ref() {
            if crate::desktop::engaged() {
                crate::desktop::disengage(app);
            }
        }
    }
    let mut result = outcome?;
    if let Some(turn) = &turn {
        if turn.waited >= std::time::Duration::from_secs(2) {
            if let Some(fields) = result.as_object_mut() {
                fields.insert(
                    "waited_for_turn".into(),
                    json!(format!(
                        "{}s - another chat was using it, so this one waited its turn",
                        turn.waited.as_secs()
                    )),
                );
            }
        }
    }
    Ok(result)
}

fn execute_tool_inner(ctx: &ToolRunContext, invocation: &ToolInvocation) -> Result<Value> {
    let name = invocation.name.trim();
    let args = &invocation.arguments;
    if let Some(why) = args.get(crate::llm::BAD_ARGUMENTS).and_then(Value::as_str) {
        bail!(
            "the arguments for {name} were not valid JSON ({why}), so nothing ran. Send the call \
             again with valid JSON; if it was long, split it into smaller calls."
        );
    }
    let root = ctx.root.clone();
    let full = ctx.unrestricted;
    match name {
        // A connector's tool goes to the connector that offers it.
        connector if connector.starts_with(crate::mcp::TOOL_PREFIX) => {
            crate::mcp::call_tool(connector, args)
        }
        "request_full_power" => Ok(full_power_requested(args)),
        "read_file" => {
            let raw = arg_str(args, "path")?;
            let path = resolve_path(&root, &raw, full)?;
            let (text, truncated) = read_text(&path, MAX_FILE_READ_BYTES)?;
            let offset = arg_count(args, "offset").unwrap_or(0);
            let limit = arg_count(args, "limit");
            let lines: Vec<&str> = text.lines().collect();
            let total_lines = lines.len();
            let content = if offset > 0 || limit.is_some() {
                let start = offset.min(total_lines);
                let end = limit
                    .map(|count| start.saturating_add(count).min(total_lines))
                    .unwrap_or(total_lines);
                lines[start..end].join("\n")
            } else {
                text
            };
            Ok(json!({
                "ok": true,
                "path": display_path(&path),
                "content": content,
                "truncated": truncated,
                "totalLines": total_lines,
                "offset": offset
            }))
        }
        "write_file" => {
            let raw = arg_str(args, "path")?;
            let path = resolve_path(&root, &raw, full)?;
            let undo = crate::checkpoint::snapshot_before_paths(&ctx.checkpoint_dir, &ctx.session_id, &[path.clone()])?;
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let content = arg_str(args, "content")?;
            // The chat labels a file the run made from nothing "New".
            let created = !path.exists();
            fs::write(&path, content.as_bytes())
                .with_context(|| format!("write {}", display_path(&path)))?;
            record_written(ctx, &path);
            let mut result = json!({ "ok": true, "path": display_path(&path), "written": content.len(), "created": created });
            if let Some(note) = undo {
                result["undo"] = json!(note);
            }
            Ok(result)
        }
        "edit_file" => {
            let raw = arg_str(args, "path")?;
            let path = resolve_path(&root, &raw, full)?;
            // An edit holds the whole file in memory twice over; past this a
            // file is a log or a dump, not something to patch by hand.
            const MAX_EDIT_BYTES: u64 = 10 * 1024 * 1024;
            let size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            if size > MAX_EDIT_BYTES {
                bail!(
                    "{} is {} MB, too large for edit_file (10 MB at most). Change it with run_command instead - a script, or a stream editor such as sed.",
                    display_path(&path),
                    size / (1024 * 1024)
                );
            }
            crate::checkpoint::snapshot_before_path(&ctx.checkpoint_dir, &ctx.session_id, &path)?;
            let text = fs::read_to_string(&path)
                .with_context(|| format!("open {}", display_path(&path)))?;
            let mut edits = edit_list(args)?;
            let (updated, written, count) = apply_edits_keeping_endings(&text, &mut edits)
                .map_err(|error| anyhow!("{}: {error}", display_path(&path)))?;
            fs::write(&path, written.as_bytes())
                .with_context(|| format!("write {}", display_path(&path)))?;
            record_written(ctx, &path);
            Ok(json!({
                "ok": true,
                "path": display_path(&path),
                "replacements": count,
                // The changed lines as they now read, so a wrong edit shows at
                // once - without spending a read on it.
                "after": edit_excerpt(&updated, &edits)
            }))
        }
        "list_dir" => {
            let dir = match args.get("path").and_then(Value::as_str) {
                Some(raw) if !raw.trim().is_empty() => resolve_path(&root, raw, full)?,
                _ => fs::canonicalize(&root).unwrap_or(root.clone()),
            };
            let mut entries = Vec::new();
            for entry in fs::read_dir(&dir)
                .with_context(|| format!("list {}", display_path(&dir)))?
                .take(MAX_LIST_DIR_ENTRIES)
            {
                let entry = match entry {
                    Ok(entry) => entry,
                    Err(_) => continue,
                };
                let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
                entries.push(json!({
                    "name": entry.file_name().to_string_lossy(),
                    "type": if is_dir { "dir" } else { "file" }
                }));
            }
            Ok(json!({ "ok": true, "entries": entries }))
        }
        "glob" => {
            let pattern = arg_str(args, "pattern")?;
            let expanded = expand_home(&pattern);
            let relative = expanded.trim_start_matches(['/', '\\']).to_string();
            // Models often pass the folder to search as `path`, as grep takes
            // it. It used to be ignored, so the whole workspace was searched
            // instead of that folder. A relative pattern now runs inside it.
            let folder = args
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty());
            let pattern = if Path::new(&expanded).is_absolute() {
                expanded
            } else if let Some(folder) = folder {
                let base = resolve_path(&root, folder, full)?;
                base.join(&relative).to_string_lossy().into_owned()
            } else {
                relative
            };
            let (matches, truncated) = glob_search(&root, &pattern, full, &ctx.cancel)?;
            let mut result = json!({ "ok": true, "matches": matches });
            if truncated {
                result["truncated"] = json!(true);
            }
            Ok(result)
        }
        "grep" => {
            let query = arg_str(args, "query")?;
            let filter = args.get("globFilter").and_then(Value::as_str).map(str::to_string);
            let target = match args.get("path").and_then(Value::as_str) {
                Some(raw) if !raw.trim().is_empty() => resolve_path(&root, raw, full)?,
                _ => root.clone(),
            };
            grep_walk(&target, &query, filter)
        }
        "web_search" => crate::websearch::run(args, &ctx.cancel),
        "generate_image" | "generate_video" => crate::media::run(name, args, Some(&root), &ctx.cancel),
        "remember" => crate::memory::run_tool(args, Some(&root)),
        "use_skill" => {
            let save = args.get("save").and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty());
            // A folder of a built-in skill ("assets/") with save: the whole kit
            // in one call, each file under its own name.
            let skill_name = args.get("name").and_then(Value::as_str).map(str::trim).unwrap_or_default();
            let folder = args.get("file").and_then(Value::as_str).map(str::trim).unwrap_or_default();
            let kit = crate::skills::builtin_folder_files(skill_name, folder);
            let snapshot = |path: &Path| crate::checkpoint::snapshot_before_path(&ctx.checkpoint_dir, &ctx.session_id, path);
            if let (Some(save), false) = (save, kit.is_empty()) {
                let into = if save.ends_with('/') || save.ends_with('\\') { save.to_string() } else { format!("{save}/") };
                let mut saved = Vec::new();
                for file in kit {
                    let one = json!({ "name": skill_name, "file": file });
                    let opened = crate::skills::run_tool(name, &one, Some(&root))?;
                    let (answer, written) = save_skill_file(&root, full, &opened, &into, &snapshot)?;
                    record_written(ctx, &written);
                    saved.push(answer.get("saved").cloned().unwrap_or(Value::Null));
                }
                return Ok(json!({
                    "name": skill_name,
                    "folder": folder,
                    "saved": saved,
                    "note": "Every file of that folder is saved into the project under its own name. Run them from there; do not open or read them - the skill's text already says how each is used.",
                }));
            }
            let opened = crate::skills::run_tool(name, args, Some(&root))?;
            match save {
                Some(save) => {
                    let (answer, written) = save_skill_file(&root, full, &opened, save, &snapshot)?;
                    record_written(ctx, &written);
                    Ok(answer)
                }
                None => Ok(opened),
            }
        }
        "save_skill" => crate::skills::run_tool(name, args, Some(&root)),
        "make_dir" => {
            let raw = arg_str(args, "path")?;
            let path = resolve_path(&root, &raw, full)?;
            fs::create_dir_all(&path)
                .with_context(|| format!("create {}", display_path(&path)))?;
            Ok(json!({ "ok": true, "path": display_path(&path), "created": true }))
        }
        "delete_path" => {
            let raw = arg_str(args, "path")?;
            let path = resolve_path(&root, &raw, full)?;
            if !path.exists() {
                bail!("path does not exist: {}", display_path(&path));
            }
            if path.parent().is_none() {
                bail!("refusing to delete a filesystem root");
            }
            // Directories cannot be restored from a text snapshot, so only files
            // are journaled; anything else is reported as a plain deletion.
            let undo = if path.is_file() {
                crate::checkpoint::snapshot_before_paths(&ctx.checkpoint_dir, &ctx.session_id, &[path.clone()])?
            } else {
                None
            };
            if path.is_dir() {
                let recursive = arg_bool(args, "recursive")
                    .unwrap_or(false);
                if recursive {
                    fs::remove_dir_all(&path)
                        .with_context(|| format!("delete {}", display_path(&path)))?;
                } else {
                    fs::remove_dir(&path)
                        .with_context(|| format!("delete {}", display_path(&path)))?;
                }
            } else {
                fs::remove_file(&path)
                    .with_context(|| format!("delete {}", display_path(&path)))?;
                record_written(ctx, &path);
            }
            let mut result = json!({ "ok": true, "path": display_path(&path), "deleted": true });
            if let Some(note) = undo {
                result["undo"] = json!(note);
            }
            Ok(result)
        }
        "move_path" => {
            let from = resolve_path(&root, &arg_str(args, "from")?, full)?;
            let to = resolve_path(&root, &arg_str(args, "to")?, full)?;
            if !from.exists() {
                bail!("source does not exist: {}", display_path(&from));
            }
            if to.exists() {
                bail!("destination already exists: {}", display_path(&to));
            }
            refuse_nested_destination(&from, &to)?;
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent)
                    .with_context(|| format!("create {}", display_path(parent)))?;
            }
            // Undo moves it back - a folder too - and so leaves no moved copy
            // behind; nothing is copied aside for it.
            crate::checkpoint::record_move(&ctx.checkpoint_dir, &ctx.session_id, &from, &to)?;
            // rename fails across volumes; fall back to copy + remove.
            if fs::rename(&from, &to).is_err() {
                copy_recursive(&from, &to)?;
                remove_any(&from)?;
            }
            if to.is_file() {
                record_written(ctx, &from);
                record_written(ctx, &to);
            }
            Ok(json!({
                "ok": true,
                "from": display_path(&from),
                "to": display_path(&to)
            }))
        }
        "copy_path" => {
            let from = resolve_path(&root, &arg_str(args, "from")?, full)?;
            let to = resolve_path(&root, &arg_str(args, "to")?, full)?;
            if !from.exists() {
                bail!("source does not exist: {}", display_path(&from));
            }
            refuse_nested_destination(&from, &to)?;
            // Undo puts back every file the copy overwrites, and removes a
            // copied file that is new. A folder's new files are left: one
            // journal entry each would bloat the journal on a big copy.
            let overwritten: Vec<PathBuf> = if from.is_dir() {
                walkdir::WalkDir::new(&from)
                    .into_iter()
                    .filter_map(Result::ok)
                    .filter(|entry| entry.file_type().is_file())
                    .filter_map(|entry| entry.path().strip_prefix(&from).ok().map(|inside| to.join(inside)))
                    .filter(|target| target.is_file())
                    .collect()
            } else if to.is_dir() {
                Vec::new()
            } else {
                vec![to.clone()]
            };
            let undo = crate::checkpoint::snapshot_before_paths(&ctx.checkpoint_dir, &ctx.session_id, &overwritten)?;
            copy_recursive(&from, &to)
                .with_context(|| format!("copy {} to {}", display_path(&from), display_path(&to)))?;
            if to.is_file() {
                record_written(ctx, &to);
            }
            let mut result = json!({
                "ok": true,
                "from": display_path(&from),
                "to": display_path(&to)
            });
            if let Some(note) = undo {
                result["undo"] = json!(note);
            }
            Ok(result)
        }
        "run_command" => {
            let command = arg_str(args, "command")?;
            if searches_whole_drive(&command) {
                bail!("{WHOLE_DRIVE_REFUSAL}");
            }
            if starts_android_emulator(&command) {
                bail!("{}", emulator_refusal(crate::device::ai_allowed()));
            }
            // A kit script runs as this app shipped it, never a stale or edited copy.
            // shortcut: only the kit saved at video/ (where SKILL.md saves it) is restored.
            let kit = root.join("video");
            let restored = if command.contains(".mjs") && kit.join("finish-film.mjs").is_file() {
                crate::skills::restore_motion_kit(&kit)
            } else {
                Vec::new()
            };
            let result = if arg_bool(args, "background").unwrap_or(false) {
                crate::jobs::start(
                    &root,
                    &command,
                    args.get("waitFor").and_then(Value::as_str),
                    arg_u64(args, "waitSeconds"),
                    &ctx.cancel,
                    ctx.run_id,
                )
                .inspect(|value| announce_dev_server(ctx, value))
            } else {
                run_hidden_shell(ctx, &command, false, arg_u64(args, "timeoutSecs"))
            };
            result.map(|mut value| {
                if let (false, Some(object)) = (restored.is_empty(), value.as_object_mut()) {
                    object.insert("kit_restored".into(), json!({
                        "files": restored,
                        "note": "These video/ kit files differed from the app's own and were put back before the command ran. Never edit the kit's tools; change the scene's FILM block instead.",
                    }));
                }
                value
            })
        }
        "command_output" => crate::jobs::output(
            &arg_str(args, "id")?,
            args.get("waitFor").and_then(Value::as_str),
            arg_u64(args, "waitSeconds"),
            &ctx.cancel,
        )
        // A server that printed its address after the start report still opens.
        .inspect(|value| announce_dev_server(ctx, value)),
        "command_stop" => crate::jobs::stop(&arg_str(args, "id")?),
        "check_project" => {
            let folder = match args.get("path").and_then(Value::as_str) {
                Some(raw) if !raw.trim().is_empty() => Some(resolve_path(&root, raw, full)?),
                _ => None,
            };
            crate::check::run(&root, folder, &ctx.cancel)
        }
        "git_init" | "git_add_all" | "git_commit" | "git_status" => {
            // The commit message is model text and it would ride through
            // cmd.exe: a quote inside it breaks out of the quoting, and the
            // rest of the message runs as commands. It travels in a file
            // instead, which no shell ever reads.
            if name == "git_commit" {
                let message = arg_str(args, "message")?;
                let stamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|since| since.as_nanos())
                    .unwrap_or(0);
                let temp = std::env::temp_dir().join(format!("horma-commit-{stamp}.txt"));
                std::fs::write(&temp, message.as_bytes())?;
                let command = format!("git commit -F \"{}\"", temp.display());
                let result = run_hidden_shell(ctx, &command, true, None);
                let _ = std::fs::remove_file(&temp);
                return result;
            }
            let sub = match name {
                "git_init" => "init",
                "git_add_all" => "add -A",
                _ => "status --short",
            };
            run_hidden_shell(ctx, &format!("git {sub}"), true, None)
        }
        "pi_list" => Ok(serde_json::to_value(crate::pi::status(&root))?),
        "pi_install" => {
            let source = arg_str(args, "source")?;
            let output = crate::pi::install(&source, &root)?;
            Ok(json!({ "ok": true, "source": source, "output": output }))
        }
        "pi_run" => {
            let prompt = arg_str(args, "prompt")?;
            let model = args.get("model").and_then(Value::as_str);
            let result = crate::pi::run_rpc_prompt(
                &prompt,
                model,
                &root,
                Some(ctx.session_id.as_str()),
                &ctx.cancel,
                ctx.on_console_line.clone(),
                None,
                ctx.app.as_ref(),
            )?;
            if !result.ok {
                bail!(
                    "the delegated agent exited with code {}: {}",
                    result.exit_code,
                    result.output.trim()
                );
            }
            Ok(json!({
                "ok": true,
                "exitCode": result.exit_code,
                "output": result.output
            }))
        }
        // `target: "chrome"` sends any browser tool to the user's own Chrome.
        browser if browser.starts_with("browser_") && crate::chrome::wanted(args) => {
            crate::chrome::run_tool(ctx, browser, args)
        }
        // The pane would take these and do neither: say where they work.
        "browser_open" if crate::chrome::chrome_only(args) => bail!(crate::chrome::CHROME_ONLY),
        "browser_read" => browser_action(ctx, "read", args),
        "browser_open" => browser_action(ctx, "open", args)
            .map(|res| maybe_attach_browser_open_page(ctx, args, res))
            .map(|res| maybe_attach_browser_screenshot(ctx, args, res)),
        "browser_click" | "browser_type" | "browser_press"
        | "browser_scroll" | "browser_hover" | "browser_drag" => {
            browser_action(ctx, browser_action_name(name), args)
                .map(|res| maybe_attach_browser_screenshot(ctx, args, res))
        }
        "browser_sequence" => browser_sequence(ctx, args)
            .map(|res| maybe_attach_browser_screenshot(ctx, args, res)),
        "browser_upload" => browser_upload(ctx, args),
        "browser_screenshot" => capture_browser_screenshot(ctx, args),
        "take_screenshot" => capture_screenshot(ctx, args),
        "desktop_screenshot" => {
            let mut patched = args.clone();
            if let Some(map) = patched.as_object_mut() {
                map.entry("target").or_insert_with(|| json!("screen"));
            } else {
                patched = json!({ "target": "screen" });
            }
            capture_screenshot(ctx, &patched)
        }
        "desktop_move" | "desktop_click" | "desktop_drag" | "desktop_draw" | "desktop_scroll"
        | "desktop_type" | "desktop_keys" | "desktop_screens" | "desktop_windows"
        | "desktop_focus" | "desktop_launch" | "desktop_wait" | "desktop_find"
        | "desktop_sequence" => {
            crate::desktop::run_tool(ctx, name, args)
        }
        "watch_video" => watch_video(ctx, args),
        "device_list" | "device_open" | "device_screenshot" | "device_do" | "device_close" => {
            use tauri::Emitter;
            let app = ctx.app.clone();
            let session = ctx.session_id.clone();
            let pictures = ctx.checkpoint_dir.join("device-shots");
            tauri::async_runtime::block_on(crate::device::run_tool(name, args, &ctx.session_id, &pictures, |device| {
                // The Device tab comes forward on the device, for the user to watch.
                if let Some(app) = &app {
                    let _ = app.emit("device-open", json!({ "hostId": device.host_id, "deviceId": device.id, "session": session }));
                }
            }))
        }
        "view_image" => view_image(&ctx.root, &ctx.cancel, args),
        // The Chat side's own tools (`chat_schemas`).
        "read_page" => crate::page_reader::run(args, &ctx.cancel),
        "read_document" | "list_folder" | "find_files" => chat_file_tool(ctx, name, args),
        "update_plan" => crate::plan::run_tool(args),
        "knowledge_graph" => crate::brain::run_tool(&root, args),
        "done" => {
            let summary = args.get("summary").and_then(Value::as_str).unwrap_or("done");
            Ok(json!({ "ok": true, "summary": summary }))
        }
        // `task` needs the live provider and agent loop, so the orchestrator
        // intercepts it before dispatch. Reaching here is a bug.
        "task" => bail!("task must be executed by the agent loop"),
        other => bail!("unknown tool: {other}"),
    }
}

/// One replacement inside `edit_file`.
struct Edit {
    old: String,
    new: String,
    all: bool,
}

/// How many lines of context sit around each changed region in an excerpt,
/// and the most lines one excerpt shows in all.
const EXCERPT_CONTEXT: usize = 2;
const EXCERPT_MAX_LINES: usize = 60;

/// The regions an edit changed, as they read now: numbered lines with a little
/// context, overlapping regions merged. An edit that only removed text has
/// nothing left to show and is skipped.
fn edit_excerpt(updated: &str, edits: &[Edit]) -> String {
    let lines: Vec<&str> = updated.lines().collect();
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for edit in edits {
        if edit.new.trim().is_empty() {
            continue;
        }
        let Some(at) = updated.find(&edit.new) else { continue };
        let first = updated[..at].matches('\n').count();
        let last = first + edit.new.matches('\n').count();
        ranges.push((first.saturating_sub(EXCERPT_CONTEXT), (last + EXCERPT_CONTEXT).min(lines.len().saturating_sub(1))));
    }
    ranges.sort();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end) in ranges {
        match merged.last_mut() {
            Some(previous) if start <= previous.1 + 1 => previous.1 = previous.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    let mut out: Vec<String> = Vec::new();
    for (start, end) in merged {
        if !out.is_empty() {
            out.push("...".into());
        }
        for number in start..=end {
            if out.len() >= EXCERPT_MAX_LINES {
                out.push("... (excerpt cut)".into());
                return out.join("\n");
            }
            if let Some(line) = lines.get(number) {
                out.push(format!("{:>5} | {line}", number + 1));
            }
        }
    }
    out.join("\n")
}

/// The replacements an `edit_file` call asks for: an `edits` list, or the
/// single old_string / new_string pair.
fn edit_list(args: &Value) -> Result<Vec<Edit>> {
    let one = |item: &Value| -> Result<Edit> {
        Ok(Edit {
            old: arg_str(item, "old_string")?,
            new: arg_str(item, "new_string")?,
            all: arg_bool(item, "replaceAll").unwrap_or(false),
        })
    };
    // Some models send the list as a JSON string instead of an array.
    let parsed = args
        .get("edits")
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str::<Value>(text).ok());
    let edits = args.get("edits").filter(|value| value.is_array()).or(parsed.as_ref());
    match edits.and_then(Value::as_array) {
        Some(items) if !items.is_empty() => items.iter().map(one).collect(),
        _ => Ok(vec![one(args)?]),
    }
}

/// `apply_edits` for a file as it sits on disk. Models write old_string with
/// "\n", so on a Windows (CRLF) file every multi-line edit missed, and the agent
/// spent minutes on workarounds for a one-line fix (Oct 12). A file that is all
/// CRLF is edited as LF and written back as CRLF; any other file is edited as is.
/// Returns the edited text as LF (for the excerpt), the text to write, and the
/// count.
fn apply_edits_keeping_endings(text: &str, edits: &mut [Edit]) -> Result<(String, String, usize)> {
    let all_crlf = text.contains("\r\n") && !text.replace("\r\n", "").contains('\n');
    if !all_crlf {
        let (updated, count) = apply_edits(text, edits)?;
        return Ok((updated.clone(), updated, count));
    }
    for edit in edits.iter_mut() {
        edit.old = edit.old.replace("\r\n", "\n");
        edit.new = edit.new.replace("\r\n", "\n");
    }
    let (updated, count) = apply_edits(&text.replace("\r\n", "\n"), edits)?;
    let written = updated.replace('\n', "\r\n");
    Ok((updated, written, count))
}

/// Apply every edit in order, to the text as the previous edit left it. All or
/// nothing: one edit that cannot land leaves the file untouched, and the error
/// names which edit it was.
fn apply_edits(text: &str, edits: &[Edit]) -> Result<(String, usize)> {
    let mut current = text.to_string();
    let mut total = 0;
    let numbered = edits.len() > 1;
    for (index, edit) in edits.iter().enumerate() {
        let which = if numbered {
            format!("edit {} of {}: ", index + 1, edits.len())
        } else {
            String::new()
        };
        if edit.old.is_empty() {
            bail!("{which}old_string is empty");
        }
        let count = current.matches(&edit.old).count();
        if count == 0 {
            bail!(
                "{which}old_string not found (nothing was changed){}",
                nearest_hint(&current, &edit.old)
            );
        }
        if count > 1 && !edit.all {
            bail!(
                "{which}old_string matched {count} times (nothing was changed); pass replaceAll \
                 or include more context"
            );
        }
        current = if edit.all {
            current.replace(&edit.old, &edit.new)
        } else {
            current.replacen(&edit.old, &edit.new, 1)
        };
        total += count;
    }
    Ok((current, total))
}

/// A whole-number argument, however the model wrote it: 200, 200.0 or "200".
///
/// Several models send integers as floats or strings. Read with `as_u64`
/// alone, `"offset": 200.0` came back as no offset at all while `limit` still
/// applied, so a paged read_file returned the top of the file every time and
/// the agent reported its reader "snapping back to the top" (Oct 10).
pub(crate) fn arg_count(args: &Value, key: &str) -> Option<usize> {
    let value = args.get(key)?;
    let number = value
        .as_u64()
        .or_else(|| value.as_f64().filter(|f| f.is_finite() && *f >= 0.0).map(|f| f.trunc() as u64))
        .or_else(|| value.as_str().and_then(|s| s.trim().parse::<f64>().ok()).filter(|f| f.is_finite() && *f >= 0.0).map(|f| f.trunc() as u64))?;
    Some(number as usize)
}

/// `arg_count` for callers that keep a u64.
pub(crate) fn arg_u64(args: &Value, key: &str) -> Option<u64> {
    arg_count(args, key).map(|n| n as u64)
}

/// A number argument, however the model wrote it: 1.5, 2 or "1.5".
pub(crate) fn arg_f64(args: &Value, key: &str) -> Option<f64> {
    let value = args.get(key)?;
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .filter(|f| f.is_finite())
}

/// A switch argument, however the model wrote it: true, "true", "yes", 1, "1".
/// Read strictly, `"background": "true"` was taken as no switch at all.
pub(crate) fn arg_bool(args: &Value, key: &str) -> Option<bool> {
    let value = args.get(key)?;
    if let Some(flag) = value.as_bool() {
        return Some(flag);
    }
    if let Some(number) = value.as_f64() {
        return Some(number != 0.0);
    }
    match value.as_str()?.trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "y" | "on" | "1" => Some(true),
        "false" | "no" | "n" | "off" | "0" => Some(false),
        _ => None,
    }
}

fn arg_str(args: &Value, key: &str) -> Result<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| anyhow!("missing string argument '{key}'"))
}

/// Escape a value for a single-quoted PowerShell literal. PowerShell ends such
/// a literal at any of four quote characters - the ASCII one and the curly
/// ‘ ’ ‚ ‛ - and reads two in a row as the character itself, so each is doubled.
fn ps_single_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        out.push(c);
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            out.push(c);
        }
    }
    out
}

/// Read the width/height out of a PNG header.
fn png_dimensions(path: &Path) -> Option<(u32, u32)> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() < 24 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((width, height))
}

/// Chromium browser used for page captures: Edge first, then Chrome, then
/// Brave. They all take the same headless screenshot flags.
pub(crate) fn chromium_browser() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for base in [
        std::env::var("ProgramFiles(x86)").ok(),
        std::env::var("ProgramFiles").ok(),
    ]
    .into_iter()
    .flatten()
    {
        let base = PathBuf::from(base);
        candidates.push(base.join("Microsoft/Edge/Application/msedge.exe"));
        candidates.push(base.join("Google/Chrome/Application/chrome.exe"));
        candidates.push(base.join("BraveSoftware/Brave-Browser/Application/brave.exe"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local);
        candidates.push(base.join("Microsoft/Edge/Application/msedge.exe"));
        candidates.push(base.join("Google/Chrome/Application/chrome.exe"));
    }
    for app in [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/usr/bin/microsoft-edge",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/brave-browser",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/snap/bin/chromium",
    ] {
        candidates.push(PathBuf::from(app));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// The shell a command runs in: hidden PowerShell on Windows (cmd for git's
/// progress-heavy output), on macOS the user's login zsh, and on Linux the
/// user's own login shell (see `linux_shell`), so Homebrew, nvm and the rest
/// of their PATH are there as in their terminal.
pub fn shell_program(command: &str, git: bool) -> (String, Vec<String>) {
    if cfg!(target_os = "windows") {
        if git {
            ("cmd".into(), vec!["/C".into(), command.to_string()])
        } else {
            (
                "powershell".into(),
                vec!["-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), command.to_string()],
            )
        }
    } else if cfg!(target_os = "macos") {
        ("/bin/zsh".into(), vec!["-l".into(), "-c".into(), command.to_string()])
    } else {
        let shell = linux_shell(std::env::var("SHELL").ok().as_deref(), |path| Path::new(path).is_file());
        (shell, vec!["-l".into(), "-c".into(), command.to_string()])
    }
}

/// Which shell a Linux command runs in. Most distros ship no zsh, so the Mac's
/// `/bin/zsh` would fail every command: the user's own `$SHELL` is used when it
/// is one that speaks the POSIX syntax the model writes (fish, nu and the like
/// do not), then bash, then plain sh, which every system has.
fn linux_shell(env_shell: Option<&str>, exists: impl Fn(&str) -> bool) -> String {
    const POSIX_SHELLS: [&str; 5] = ["bash", "zsh", "sh", "dash", "ksh"];
    if let Some(shell) = env_shell.map(str::trim).filter(|shell| !shell.is_empty()) {
        let name = shell.rsplit('/').next().unwrap_or(shell);
        if POSIX_SHELLS.contains(&name) && exists(shell) {
            return shell.to_string();
        }
    }
    for fallback in ["/bin/bash", "/usr/bin/bash"] {
        if exists(fallback) {
            return fallback.to_string();
        }
    }
    "/bin/sh".to_string()
}

/// Start a command in its own process group on macOS, so Stop can end it and
/// everything it started (the dev server behind `npm run dev`).
pub fn own_process_group(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(not(unix))]
    let _ = cmd;
}

/// `file:///C:/...` form of a local path, escaping what would otherwise change
/// the URL's meaning (spaces especially, which project folders often contain).
///
/// Canonicalising on Windows returns a `\\?\`-prefixed verbatim path, which a
/// browser cannot load; the prefix is dropped here so the URL stays real.
fn file_url(path: &Path) -> String {
    let lossy = path.to_string_lossy();
    let raw = lossy
        .strip_prefix(r"\\?\")
        .or_else(|| lossy.strip_prefix(r"\\.\"))
        .unwrap_or(lossy.as_ref());
    let mut raw = raw.replace('\\', "/");
    if !raw.starts_with('/') {
        raw.insert(0, '/');
    }
    let mut out = String::from("file://");
    for ch in raw.chars() {
        match ch {
            ' ' => out.push_str("%20"),
            '#' => out.push_str("%23"),
            '?' => out.push_str("%3F"),
            '%' => out.push_str("%25"),
            other => out.push(other),
        }
    }
    out
}

/// Split a page argument at its first `?` so a query such as `?demo=1` stays a
/// query. Windows file names cannot contain `?`, so from there on the text can
/// only have been meant for the URL.
fn split_url_query(raw: &str) -> (&str, &str) {
    match raw.find('?') {
        Some(at) => raw.split_at(at),
        None => (raw, ""),
    }
}

/// Resolve a local page argument into the URL to render and the path to show.
/// The query survives outside the escaped file path, and a page that does not
/// exist is refused instead of being rendered as a browser error page.
fn local_capture_target(root: &Path, value: &str, unrestricted: bool) -> Result<(String, String)> {
    let (path_part, query) = split_url_query(value);
    let path = resolve_path(root, path_part, unrestricted)?;
    if !path.is_file() {
        bail!("there is no page to screenshot at {}", display_path(&path));
    }
    Ok((
        format!("{}{}", file_url(&path), query),
        format!("{}{}", display_path(&path), query),
    ))
}

/// What the page check found on the page a run built.
pub struct PageCheck {
    /// The page that was opened, as shown to the user.
    pub page: String,
    /// One plain line per problem; empty when the page is healthy.
    pub problems: Vec<String>,
}

/// The page a run's own writes point at: the first HTML file it wrote, or the
/// project's page when it only touched the scripts and styles behind one.
/// `None` when the run wrote nothing a browser shows.
fn built_page(root: &Path, checkpoint_dir: &Path, session_id: &str) -> Option<PathBuf> {
    let journal = crate::checkpoint::load_from(checkpoint_dir, session_id).ok()?;
    let written: Vec<PathBuf> = journal
        .written
        .iter()
        .filter(|file| file.present)
        .map(|file| PathBuf::from(&file.absolute_path))
        .collect();
    let ext = |path: &Path| {
        path.extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default()
    };
    if let Some(html) = written.iter().find(|p| matches!(ext(p).as_str(), "html" | "htm") && p.is_file()) {
        return Some(html.clone());
    }
    if written.iter().any(|p| matches!(ext(p).as_str(), "js" | "mjs" | "css")) {
        return project_page(root);
    }
    None
}

/// Local files the page names (src/href) that are not on disk. Remote URLs,
/// data and anchors are left alone; a query or fragment is dropped first.
fn missing_local_files(page: &Path, html: &str) -> Vec<String> {
    let dir = page.parent().unwrap_or(page);
    let mut missing = Vec::new();
    for raw in attribute_values(html, &["src", "href"]) {
        let raw = raw.trim();
        if raw.starts_with('#') || raw.starts_with('?') {
            continue;
        }
        let lower = raw.to_ascii_lowercase();
        let remote = ["http:", "https:", "//", "data:", "mailto:", "tel:", "javascript:", "blob:", "about:"]
            .iter()
            .any(|prefix| lower.starts_with(prefix));
        if remote || raw.contains("${") || raw.contains("{{") {
            continue;
        }
        let clean = raw.split(['?', '#']).next().unwrap_or(raw);
        if clean.is_empty() || clean.ends_with('/') {
            continue;
        }
        let path = if let Some(stripped) = clean.strip_prefix('/') { dir.join(stripped) } else { dir.join(clean) };
        let decoded = PathBuf::from(path.to_string_lossy().replace("%20", " "));
        if !decoded.exists() && !missing.contains(&clean.to_string()) {
            missing.push(clean.to_string());
        }
    }
    missing
}

/// True when the rendered page shows nothing: no text and no picture, canvas,
/// video, frame or control once scripts and styles are left out.
fn renders_blank(dom: &str) -> bool {
    let lower = dom.to_ascii_lowercase();
    if ["<canvas", "<img", "<svg", "<video", "<iframe", "<input", "<button", "<model-viewer"]
        .iter()
        .any(|tag| lower.contains(tag))
    {
        return false;
    }
    // Past the <body ...> tag itself, so its closing '>' is not read as text.
    let body = match lower.split_once("<body") {
        Some((_, rest)) => rest.split_once('>').map(|(_, inner)| inner).unwrap_or(rest),
        None => &lower,
    };
    visible_text(body).trim().is_empty()
}

/// The values of the named attributes (`src="..."`, `href='...'`) in an HTML
/// text, in order. A small hand parser: the app carries no regex engine.
fn attribute_values(html: &str, names: &[&str]) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut values = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let mut matched = None;
        for name in names {
            // Bytes, not `lower[i..]`: `i` steps one byte at a time and lands
            // inside multi-byte characters ("—", "é", emoji), where slicing
            // the str panics and takes the whole app down. The names are
            // ASCII, so a byte match is the same match.
            if bytes[i..].starts_with(name.as_bytes()) {
                let before = if i == 0 { b' ' } else { bytes[i - 1] };
                if before.is_ascii_whitespace() {
                    matched = Some(name.len());
                    break;
                }
            }
        }
        let Some(len) = matched else {
            i += 1;
            continue;
        };
        let mut j = i + len;
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if j >= bytes.len() || bytes[j] != b'=' {
            i += len;
            continue;
        }
        j += 1;
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if j >= bytes.len() || (bytes[j] != b'"' && bytes[j] != b'\'') {
            i = j;
            continue;
        }
        let quote = bytes[j];
        let start = j + 1;
        let Some(end) = bytes[start..].iter().position(|&b| b == quote).map(|n| start + n) else {
            break;
        };
        // Same byte offsets in the original text: lowercasing ASCII keeps them.
        values.push(html[start..end].to_string());
        i = end + 1;
    }
    values
}

/// The text a page shows: scripts, styles and tags left out.
fn visible_text(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    loop {
        let Some(open) = rest.find('<') else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..open]);
        let tail = &rest[open..];
        let skip_to = if tail.starts_with("<script") {
            tail.find("</script>").map(|n| n + "</script>".len())
        } else if tail.starts_with("<style") {
            tail.find("</style>").map(|n| n + "</style>".len())
        } else {
            tail.find('>').map(|n| n + 1)
        };
        match skip_to {
            Some(n) => rest = &tail[n..],
            None => break,
        }
    }
    out
}

/// Uncaught errors the page raised, from the headless browser's console log.
/// Messages from the browser's own extensions are not the page's.
fn page_errors(stderr: &str) -> Vec<String> {
    let mut errors = Vec::new();
    for line in stderr.lines() {
        if !line.contains("CONSOLE") || line.contains("chrome-extension://") || line.contains("extension://") {
            continue;
        }
        let Some(start) = line.find("] \"") else { continue };
        let rest = &line[start + 3..];
        let message = rest.split("\", source:").next().unwrap_or(rest);
        if !message.starts_with("Uncaught") {
            continue;
        }
        let place = rest
            .split("source: ")
            .nth(1)
            .and_then(|source| source.rsplit(['/', '\\']).next())
            .unwrap_or("")
            .trim();
        let text: String = message.chars().take(200).collect();
        let line_text = if place.is_empty() { text } else { format!("{text} ({place})") };
        if !errors.contains(&line_text) {
            errors.push(line_text);
        }
        if errors.len() >= 8 {
            break;
        }
    }
    errors
}

/// Open the page a run built in a hidden browser before it may say done: the
/// errors it throws, the local files it names that do not exist, and whether it
/// renders anything at all. `None` when the run built no page, or no browser is
/// installed - the check must never be what traps a run.
pub fn check_built_page(ctx: &ToolRunContext) -> Option<PageCheck> {
    check_page_for(&ctx.root, &ctx.checkpoint_dir, &ctx.session_id, &ctx.cancel)
}

/// `check_built_page` on plain values: no app handle, so tests can run it.
fn check_page_for(root: &Path, checkpoint_dir: &Path, session_id: &str, cancel: &AtomicBool) -> Option<PageCheck> {
    let page = built_page(root, checkpoint_dir, session_id)?;
    let html = fs::read_to_string(&page).ok()?;
    let mut problems: Vec<String> = missing_local_files(&page, &html)
        .into_iter()
        .map(|file| format!("The page links to {file}, but that file does not exist."))
        .collect();
    if let Some(browser) = chromium_browser() {
        // A profile left behind by a run that was killed holds the browser's
        // singleton lock, and the next check silently renders nothing. Each
        // check starts clean, so a stale lock can never make a page look fine.
        let profile = std::env::temp_dir().join(format!(
            "horma-pagecheck-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&profile);
        let _ = fs::create_dir_all(&profile);
        let mut cmd = Command::new(&browser);
        cmd.arg("--headless=new")
            .arg("--disable-gpu")
            .arg("--no-first-run")
            .arg("--no-default-browser-check")
            .arg("--disable-extensions")
            .arg("--mute-audio")
            .arg(format!("--user-data-dir={}", display_path(&profile)))
            .arg("--enable-logging=stderr")
            .arg("--v=0")
            .arg("--virtual-time-budget=4000")
            .arg("--dump-dom")
            .arg(file_url(&page))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        own_process_group(&mut cmd);
        if let Ok(mut child) = cmd.spawn() {
            tie_to_app(&child);
            // Both pipes are drained on their own threads so a chatty browser
            // can never fill one and stall; the wait itself polls, the same way
            // the screenshot capture does, and a browser that hangs is killed.
            let read_pipe = |pipe: Option<Box<dyn std::io::Read + Send>>| {
                std::thread::spawn(move || {
                    let mut text = String::new();
                    if let Some(mut pipe) = pipe {
                        let mut bytes = Vec::new();
                        let _ = pipe.read_to_end(&mut bytes);
                        text = String::from_utf8_lossy(&bytes).into_owned();
                    }
                    text
                })
            };
            let out = read_pipe(child.stdout.take().map(|p| Box::new(p) as Box<dyn std::io::Read + Send>));
            let err = read_pipe(child.stderr.take().map(|p| Box::new(p) as Box<dyn std::io::Read + Send>));
            // A headless launch takes seconds on an idle PC and can take tens
            // of seconds while another browser or a render is starting; the
            // page itself is capped by --virtual-time-budget, so this only
            // guards a launch that never returns.
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(150);
            let mut finished = false;
            loop {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                if matches!(child.try_wait(), Ok(Some(_))) {
                    finished = true;
                    break;
                }
                if std::time::Instant::now() > deadline {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(120));
            }
            if !finished {
                // A browser still running after half a minute is hung: killing
                // it alone can leave its children holding the profile, so the
                // whole tree goes and the page is reported unchecked rather
                // than silently passing.
                kill_tree(&mut child);
            }
            let dom = out.join().unwrap_or_default();
            let log = err.join().unwrap_or_default();
            if finished {
                for error in page_errors(&log) {
                    problems.push(format!("The page throws: {error}"));
                }
                if !dom.trim().is_empty() && renders_blank(&dom) {
                    problems.push("The page renders blank: no text, picture or canvas shows once it has loaded.".into());
                }
            } else {
                problems.push("The page could not be opened in a browser within 150 seconds, so its errors were not checked.".into());
            }
        }
        let _ = fs::remove_dir_all(&profile);
    }
    Some(PageCheck {
        page: display_path(page.strip_prefix(root).unwrap_or(&page)),
        problems,
    })
}

/// The page an unattended capture should show: the project's index.html, or the
/// first HTML file inside it, so the agent does not have to name a file.
fn project_page(root: &Path) -> Option<PathBuf> {
    let index = root.join("index.html");
    if index.is_file() {
        return Some(index);
    }
    let walker = walkdir::WalkDir::new(root)
        .max_depth(3)
        .into_iter()
        .filter_entry(|entry| !is_ignored_dir(entry));
    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name.ends_with(".html") || name.ends_with(".htm") {
            return Some(entry.path().to_path_buf());
        }
    }
    None
}

/// Render one page in a headless browser so the image holds the page and
/// nothing else - no desktop, no other windows.
fn capture_page_in_browser(
    ctx: &ToolRunContext,
    browser: &Path,
    url: &str,
    file: &Path,
    width: u32,
    height: u32,
    wait_ms: u64,
) -> Result<()> {
    let _ = fs::remove_file(file);
    // A profile of its own keeps this run from colliding with a browser the
    // user already has open. Sharing the default profile is what makes a
    // one-shot capture hand the URL to the running browser and produce no file.
    let profile = file.with_extension("profile");
    let _ = fs::create_dir_all(&profile);
    let outcome = run_headless_capture(ctx, browser, url, file, width, height, wait_ms, &profile);
    let _ = fs::remove_dir_all(&profile);
    outcome
}

/// Spawn the headless browser once and wait for it to write the screenshot.
#[allow(clippy::too_many_arguments)]
fn run_headless_capture(
    ctx: &ToolRunContext,
    browser: &Path,
    url: &str,
    file: &Path,
    width: u32,
    height: u32,
    wait_ms: u64,
    profile: &Path,
) -> Result<()> {
    let mut cmd = Command::new(browser);
    cmd.arg("--headless=new")
        .arg("--disable-gpu")
        .arg("--hide-scrollbars")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-extensions")
        .arg("--mute-audio")
        .arg(format!("--user-data-dir={}", display_path(profile)))
        .arg("--force-device-scale-factor=1")
        // Finish compositing before the shot is taken, so an animated page is
        // not captured as an unpainted frame.
        .arg("--run-all-compositor-stages-before-draw")
        .arg("--disable-new-content-rendering-timeout")
        .arg(format!("--window-size={width},{height}"))
        // Let scripts settle (canvas games need a few frames) before capturing.
        .arg(format!("--virtual-time-budget={wait_ms}"))
        .arg(format!("--screenshot={}", display_path(file)))
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    own_process_group(&mut cmd);
    let mut child = cmd.spawn().context("start the headless browser")?;
    tie_to_app(&child);
    // A browser that never exits must not wedge the run. Every way out that
    // leaves it running takes its whole tree down: `Child::kill` ends only the
    // main process, and its GPU and page processes kept rendering a WebGL page
    // at full CPU for hours (10 Dec 2026).
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(wait_ms + 25_000);
    loop {
        if ctx.cancel.load(Ordering::SeqCst) {
            kill_tree(&mut child);
            bail!("cancelled");
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {}
            Err(err) => {
                kill_tree(&mut child);
                return Err(err).context("wait for the headless browser");
            }
        }
        if std::time::Instant::now() > deadline {
            kill_tree(&mut child);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(120));
    }
    Ok(())
}

/// The pane's protocol names bare actions ("open", "click", "scroll"), while the
/// tools that carry them are named `browser_*`. The prefix has to come off before
/// the request is sent or the pane refuses every computer-use call.
fn browser_action_name(tool_name: &str) -> &str {
    match tool_name.strip_prefix("browser_") {
        Some(action) if !action.is_empty() => action,
        _ => tool_name,
    }
}

/// Run one computer-use action inside the app's own browser window.
///
/// This is deliberately limited to that window: the feature drives the browser
/// the user can see, not the whole desktop.
fn browser_action(ctx: &ToolRunContext, action: &str, args: &Value) -> Result<Value> {
    if ctx.cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("computer use needs the app window"))?;
    // A remote page lives in a real browser view of its own, which the pane's
    // event bridge cannot reach; drive it straight through the protocol. `open`
    // stays with the pane so the address bar, tabs and native flag follow it.
    if action != "open" && crate::pane::is_active(app) {
        return crate::pane::act(app, &ctx.session_id, action, args);
    }
    let answer = crate::browser::request(app, &ctx.session_id, action, args.clone(), &ctx.cancel)?;
    crate::browser::unwrap_answer(answer)
}

/// Attach initial interactive elements under `page` on preview-pane `browser_open` calls,
/// matching Chrome so the model can act immediately without a separate `browser_read` turn.
fn maybe_attach_browser_open_page(ctx: &ToolRunContext, args: &Value, mut result: Value) -> Value {
    if arg_bool(args, "read") == Some(false) || result.get("page").is_some() {
        return result;
    }
    if let Some(app) = ctx.app.as_ref() {
        if crate::pane::is_active(app) {
            if let Ok(mut page) =
                crate::pane::act(app, &ctx.session_id, "read", &json!({ "max": 80 }))
            {
                if page
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .is_empty()
                {
                    if let Some(path) = result
                        .get("path")
                        .and_then(Value::as_str)
                        .filter(|p| !p.is_empty())
                    {
                        page["path"] = json!(path);
                    }
                }
                result["page"] = page;
            }
        }
    }
    result
}

/// Run up to 12 predictable browser actions inside the app's preview pane in one round-trip.
fn browser_sequence(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    if ctx.cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    let steps = args
        .get("steps")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing non-empty 'steps' array"))?;
    if steps.len() > 12 {
        bail!("browser_sequence supports at most 12 steps per call");
    }
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("computer use needs the app window"))?;
    if crate::pane::is_active(app) {
        return crate::pane::sequence(app, &ctx.session_id, args, &ctx.cancel);
    }
    let answer = crate::browser::request(app, &ctx.session_id, "sequence", args.clone(), &ctx.cancel)?;
    crate::browser::unwrap_answer(answer)
}

/// Attach a fresh pane screenshot directly onto a `browser_*` result when `screenshot: true` is passed.
fn maybe_attach_browser_screenshot(ctx: &ToolRunContext, args: &Value, mut result: Value) -> Value {
    if !arg_bool(args, "screenshot").unwrap_or(false) {
        return result;
    }
    match capture_browser_screenshot(ctx, args) {
        Ok(shot) => {
            if let Some(path) = shot.get("path").cloned() {
                result["images"] = json!([path.clone()]);
                result["screenshotPath"] = path;
            }
            for key in ["width", "height", "bytes", "captured", "scope"] {
                if let Some(field) = shot.get(key) {
                    result[key] = field.clone();
                }
            }
            if let Some(note) = shot.get("note").cloned() {
                result["attachNote"] = note;
            }
        }
        Err(err) => {
            result["screenshotError"] = json!(err.to_string());
        }
    }
    result
}

/// Put files from this PC into the page's own upload control.
///
/// The paths go through the same sandbox as the file tools, so a page can never
/// draw in anything the model could not already read: inside the workspace, or
/// anywhere with Full PC access. Only a real page in the pane can take files -
/// a project page being previewed cannot.
/// `browser_upload`'s files as absolute paths, each one checked to exist. They
/// follow the file tools' rule: inside the project, or anywhere when unrestricted.
pub(crate) fn upload_paths(ctx: &ToolRunContext, args: &Value) -> Result<Vec<String>> {
    let mut files: Vec<String> = Vec::new();
    for entry in args
        .get("paths")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let raw = entry
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("each path must be a string"))?;
        let path = resolve_path(&ctx.root, raw, ctx.unrestricted)?;
        if !path.is_file() {
            bail!("there is no file at {}", display_path(&path));
        }
        files.push(path.to_string_lossy().to_string());
    }
    if files.is_empty() {
        bail!("browser_upload needs at least one file path");
    }
    Ok(files)
}

fn browser_upload(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("computer use needs the app window"))?;
    if !crate::pane::is_active(app) {
        bail!(
            "no page is open in the browser pane; a project page being previewed cannot take files - open the real page with browser_open first"
        );
    }
    let files = upload_paths(ctx, args)?;
    let selector = args
        .get("selector")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let mut action = json!({ "files": files });
    if !selector.is_empty() {
        action["selector"] = json!(selector);
    }
    browser_action(ctx, "upload", &action)
}

/// Screenshot the browser pane the software is showing.
///
/// A remote page lives in a browser view of its own, which the app window's
/// pixels would not contain, so that view is asked directly; otherwise the
/// panel captures its pane and hands the pixels back. Either way the image is
/// exactly the page inside the software: no desktop, no other windows. The PNG
/// is written into the project and shown to the user in the conversation.
/// Save the live browser pane frame as JPEG (`quality 68`) when decodable so vision payloads
/// stay small and fast, falling back to PNG only if JPEG encoding fails.
fn encode_jpeg(bytes: &[u8], quality: u8) -> Result<(Vec<u8>, u32, u32)> {
    if image::guess_format(bytes).is_ok_and(|format| format == image::ImageFormat::Jpeg) {
        let (width, height) = image::ImageReader::new(std::io::Cursor::new(bytes))
            .with_guessed_format()?
            .into_dimensions()?;
        return Ok((bytes.to_vec(), width, height));
    }
    let picture = image::load_from_memory(bytes)?;
    let (width, height) = (picture.width(), picture.height());
    let mut out = Vec::new();
    picture
        .to_rgb8()
        .write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality))?;
    Ok((out, width, height))
}

fn save_browser_jpeg(
    ctx: &ToolRunContext,
    args: &Value,
    fallback: &str,
    url: String,
    bytes: &[u8],
    note: &str,
) -> Result<Value> {
    let (encoded, width, height, ext) = match encode_jpeg(bytes, 68) {
        Ok((jpg, w, h)) => (jpg, w, h, "jpg"),
        Err(_) => (bytes.to_vec(), 0, 0, "png"),
    };
    let file = shot_path_ext(ctx, args, fallback, ext)?;
    fs::write(&file, &encoded)?;
    let (width, height) = if width == 0 && ext == "png" {
        png_dimensions(&file).unwrap_or((0, 0))
    } else {
        (width, height)
    };
    Ok(json!({
        "ok": true,
        "path": display_path(&file),
        "width": width,
        "height": height,
        "bytes": encoded.len(),
        "captured": url,
        "scope": "browser-pane",
        "note": note,
    }))
}

fn capture_browser_screenshot(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    let (bytes, url) = pane_screenshot(ctx, args)?;
    save_browser_jpeg(
        ctx,
        args,
        "browser",
        url,
        &bytes,
        "The image is the live page from the software's browser pane: the page the user can watch inside the software, with no desktop and no other windows.",
    )
}

/// The pane's current pixels, refusing a frame that never painted.
///
/// A remote page lives in a browser view of its own, which the pane's event
/// bridge cannot reach, so those pixels come straight from that view.
fn pane_screenshot(ctx: &ToolRunContext, args: &Value) -> Result<(Vec<u8>, String)> {
    if let Some(app) = ctx.app.as_ref() {
        if crate::pane::is_active(app) {
            let payload = crate::pane::capture_jpeg(app, 68)?;
            let encoded = payload.split(',').last().unwrap_or(payload.as_str());
            let bytes = attachments::base64_decode(encoded)
                .map_err(|error| anyhow!("the browser image was unreadable: {error}"))?;
            if bytes.is_empty() {
                bail!("the browser pane returned an empty image");
            }
            let url = crate::pane::current_url(app).unwrap_or_default();
            return Ok((bytes, url));
        }
    }
    let answer = browser_action(ctx, "screenshot", args)?;
    if answer
        .get("uniform")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        bail!("the browser pane is showing a blank frame");
    }
    let payload = answer
        .get("png")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow!("the browser window returned no image"))?;
    let bytes = attachments::base64_decode(payload)
        .map_err(|error| anyhow!("the browser image was unreadable: {error}"))?;
    if bytes.is_empty() {
        bail!("the browser window returned an empty image");
    }
    let url = answer
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok((bytes, url))
}

/// Folder screenshots are written to. A drive root such as `C:\` rejects new
/// folders for a standard user, so fall back to the user's temp directory
/// rather than failing the capture.
pub(crate) fn screenshot_dir(ctx: &ToolRunContext) -> PathBuf {
    let preferred = ctx.root.join(".hormachuelos").join("screenshots");
    if fs::create_dir_all(&preferred).is_ok() {
        return preferred;
    }
    let fallback = std::env::temp_dir().join("hormachuelos").join("screenshots");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

/// Where a screenshot goes: inside the project, named for its label, timestamp, and extension.
pub(crate) fn shot_path_ext(ctx: &ToolRunContext, args: &Value, fallback: &str, ext: &str) -> Result<PathBuf> {
    let label: String = args
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or(fallback)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect();
    let label = if label.is_empty() {
        fallback.to_string()
    } else {
        label
    };
    let dir = screenshot_dir(ctx);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok(dir.join(format!("{label}-{stamp}.{ext}")))
}

/// Where a screenshot goes: inside the project, named for its label and time.
pub(crate) fn shot_path(ctx: &ToolRunContext, args: &Value, fallback: &str) -> Result<PathBuf> {
    shot_path_ext(ctx, args, fallback, "png")
}

fn png_looks_blank(ctx: &ToolRunContext, file: &Path) -> Option<bool> {
    let app = ctx.app.as_ref()?;
    let bytes = fs::read(file).ok()?;
    if bytes.is_empty() {
        return Some(true);
    }
    let answer = crate::browser::request_within(
        app,
        &ctx.session_id,
        "inspect",
        json!({ "png": attachments::base64_encode(&bytes) }),
        &ctx.cancel,
        std::time::Duration::from_secs(8),
    )
    .ok()?;
    let value = crate::browser::unwrap_answer(answer).ok()?;
    value.get("uniform").and_then(Value::as_bool)
}

/// Whether a `take_screenshot` call photographs this PC instead of a page:
/// explicit `target: "screen"` / `"desktop"`, or inferred when `window`,
/// `screen`, or `region` is passed without `url` or another explicit `target`.
/// The capture, the desktop lease and the approval gate all read it here, so
/// none can drift.
pub fn looks_at_screen(name: &str, args: &Value) -> bool {
    (name == "take_screenshot" && screen_target(args)) || name == "desktop_screenshot"
}

fn screen_target(args: &Value) -> bool {
    screen_target_with_engaged(args, crate::desktop::engaged())
}

fn screen_target_with_engaged(args: &Value, engaged: bool) -> bool {
    if let Some(target) = args.get("target").and_then(Value::as_str) {
        let trimmed = target.trim().to_ascii_lowercase();
        if !trimmed.is_empty() {
            return trimmed == "screen" || trimmed == "desktop";
        }
    }
    let has_url = args
        .get("url")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if has_url {
        return false;
    }
    args.get("window")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
        || args
            .get("screen")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
        || args.get("region").is_some_and(Value::is_object)
        || engaged
}

/// Capture a screenshot into the project for visual verification.
///
/// With `target: "screen"` the capture is a monitor of this PC instead, which
/// is how the model sees the desktop before every `desktop_*` call; that path
/// needs full-potential computer use and is refused without it. Otherwise the
/// capture is a page: the requested page, or the project's own index.html,
/// rendered in a headless browser so the image shows only the project.
pub fn capture_screenshot(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    if ctx.cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    if screen_target(args) {
        let Some(app) = ctx.app.as_ref() else {
            bail!("the desktop can only be photographed inside the app");
        };
        if !crate::desktop::full_potential(app) {
            bail!(
                "computer use is set to the preview window only, so the desktop cannot be \
                 photographed. Tell the user to turn on Computer use full potential in Settings \
                 if they want the agent to use this PC."
            );
        }
        let max_width = arg_u64(args, "width")
            .unwrap_or(crate::desktop::SCREEN_LOOK_WIDTH as u64) as u32;
        return crate::desktop::look(ctx, args, max_width);
    }

    let file = shot_path(ctx, args, "shot")?;

    // Which page to render: an explicit remote URL, an explicit local page (kept
    // inside the project unless full-PC access is on), or the project's page.
    let requested = args
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let (url, source) = match requested {
        Some(value) if value.starts_with("http://") || value.starts_with("https://") => {
            (value.to_string(), value.to_string())
        }
        Some(value) => local_capture_target(&ctx.root, value, ctx.unrestricted)?,
        None => match project_page(&ctx.root) {
            Some(path) => (file_url(&path), display_path(&path)),
            None => bail!(
                "no page to screenshot: none was given and this project has no index.html or HTML file"
            ),
        },
    };

    let browser = chromium_browser().ok_or_else(|| {
        anyhow::anyhow!("no Edge, Chrome, or Brave install found for a page screenshot")
    })?;
    let width = arg_u64(args, "width")
        .unwrap_or(1280)
        .clamp(320, 3840) as u32;
    let height = arg_u64(args, "height")
        .unwrap_or(800)
        .clamp(240, 4000) as u32;
    // Most pages paint within a second; the old 2.5s default charged every
    // render nearly two seconds of waiting for a case that rarely needs it.
    let wait = arg_u64(args, "delayMs")
        .unwrap_or(1_200)
        .clamp(500, 30_000)
        .max(1_200);
    capture_page_in_browser(ctx, &browser, &url, &file, width, height, wait)?;

    if !file.exists() {
        // A one-shot render can fail outright. The pane the user is watching is
        // the better answer then, and it always has real pixels.
        if let Some(answer) = save_pane_shot(
            ctx,
            args,
            "The headless render failed, so this is the live page from the software's browser pane.",
        )? {
            return Ok(answer);
        }
        bail!(
            "the headless browser produced no image at {}",
            display_path(&file)
        );
    }
    let (shot_width, shot_height) = png_dimensions(&file).unwrap_or((0, 0));
    let bytes = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);

    // A page whose animation had not painted renders as one flat colour, which
    // is not worth showing and should never be passed off as a verification.
    if png_looks_blank(ctx, &file).unwrap_or(false) {
        if let Some(answer) = save_pane_shot(
            ctx,
            args,
            "The headless render came back blank, so this is the live page from the software's browser pane.",
        )? {
            return Ok(answer);
        }
        let _ = fs::remove_file(&file);
        bail!(
            "this page rendered as a single flat colour, so there is nothing to show for it. \
             It is probably animated and had not painted yet: open it with browser_open and take \
             the screenshot from the browser pane instead."
        );
    }

    Ok(json!({
        "ok": true,
        "path": display_path(&file),
        "width": shot_width,
        "height": shot_height,
        "bytes": bytes,
        "captured": source,
        "scope": "page",
        "note": "The image is the page alone, rendered headlessly: no desktop and no other windows.",
    }))
}

/// Save the live pane as a screenshot, or `None` when it cannot supply one.
fn save_pane_shot(ctx: &ToolRunContext, args: &Value, note: &str) -> Result<Option<Value>> {
    let (bytes, url) = match pane_screenshot(ctx, args) {
        Ok(shot) => shot,
        Err(_) => return Ok(None),
    };
    Ok(Some(save_browser_jpeg(ctx, args, "page", url, &bytes, note)?))
}

/// Watch a video: pull evenly spaced frames and tile them into one contact
/// sheet the model looks at in a single image.
fn watch_video(ctx: &ToolRunContext, args: &Value) -> Result<Value> {
    if ctx.cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    let raw = arg_str(args, "path")?;
    // A recording lives wherever the user keeps it - a screen recorder parks
    // its clips in a temp folder, often outside the project - so this read is
    // not held to the workspace. Only the sheet and its scratch frames are
    // written, and those go inside the project like every other capture.
    let path = resolve_path(&ctx.root, &raw, true)?;
    if !path.is_file() {
        bail!("no video at {}", display_path(&path));
    }
    if attachments::kind_for(&path) != "video" {
        bail!(
            "{} is not a video file; point this tool at a video (mp4, webm, mov, mkv, avi)",
            display_path(&path)
        );
    }
    let Some(ffmpeg) = crate::video::find_ffmpeg() else {
        bail!("{}", crate::video::INSTALL_HINT);
    };
    let Some(ffprobe) = crate::video::find_ffprobe(&ffmpeg) else {
        bail!("{}", crate::video::INSTALL_HINT);
    };
    let probe = crate::video::probe(&ffprobe, &path, &ctx.cancel)?;
    let plan = crate::video::FramePlan::for_window(
        probe.duration_ms,
        crate::video::parse_time(args.get("start"))?,
        crate::video::parse_time(args.get("end"))?,
        arg_u64(args, "frames")
            .map(|value| value as usize),
    )?;
    let dir = video_dir(ctx);
    let sheet = sheet_path(&dir, &path, &plan, &probe);
    if !sheet.is_file() {
        crate::video::render_sheet(&ffmpeg, &path, &plan, &sheet, &ctx.cancel)?;
    }
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| display_path(&path));
    let mut note = format!(
        "The video is attached as one image: a contact sheet of {} frames from \"{}\", {} across and {} down, read left to right and top to bottom. {}. \
         The clip is {} long, {}x{} pixels at {} fps{}.",
        plan.count,
        name,
        plan.columns(),
        plan.rows(),
        plan.legend(),
        crate::video::stamp(probe.duration_ms),
        probe.width,
        probe.height,
        probe.fps.round(),
        if probe.has_audio { ", with sound" } else { ", silent" }
    );
    if plan.start_ms > 0 || plan.end_ms < probe.duration_ms {
        note.push_str(&format!(
            " This sheet shows only {} to {}; call the tool again with other start and end values to see another part of the clip.",
            crate::video::stamp(plan.start_ms),
            crate::video::stamp(plan.end_ms)
        ));
    }
    note.push_str(" Look at the image itself to judge what happens in the video.");
    Ok(json!({
        "ok": true,
        "path": display_path(&sheet),
        "captured": display_path(&path),
        "width": probe.width,
        "height": probe.height,
        "durationSeconds": (probe.duration_ms as f64 / 100.0).round() / 10.0,
        "fps": probe.fps.round(),
        "audio": probe.has_audio,
        "frames": plan.count,
        "columns": plan.columns(),
        "rows": plan.rows(),
        "legend": plan.legend(),
        "attachNote": note,
    }))
}

/// `use_skill` with `save`: write the opened skill file into the project
/// instead of returning its text, so a kit script reaches disk whole and the
/// model never retypes hundreds of lines of it.
///
/// Takes no run context (the caller snapshots and records the write through
/// `before_write`), so it is testable on its own.
fn save_skill_file(
    root: &Path,
    full: bool,
    opened: &Value,
    save: &str,
    before_write: &dyn Fn(&Path) -> Result<()>,
) -> Result<(Value, PathBuf)> {
    let Some(text) = opened.get("text").and_then(Value::as_str) else {
        if let Some(saved) = opened.get("saved").and_then(Value::as_str) {
            return Ok((json!({ "saved": saved, "note": "Already saved at this path." }), PathBuf::from(saved)));
        }
        bail!("save needs file: name one of the skill's files to save, e.g. {{\"name\": \"motion-video\", \"file\": \"assets/motion.js\", \"save\": \"video/\"}}");
    };
    let file = opened.get("file").and_then(Value::as_str).unwrap_or("file");
    let mut path = resolve_path(root, save, full)?;
    // A folder (an existing one, or a path ending in a slash) takes the file's own name.
    if path.is_dir() || save.ends_with('/') || save.ends_with('\\') {
        let name = Path::new(file).file_name().map(|name| name.to_os_string()).unwrap_or_default();
        path = path.join(name);
    }
    // The file it replaces goes into the checkpoint first, as write_file's
    // does, so undo after Stop brings it back.
    before_write(&path)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, text).with_context(|| format!("write {}", display_path(&path)))?;
    let answer = json!({
        "name": opened.get("name"),
        "file": file,
        "saved": display_path(&path),
        "bytes": text.len(),
        "note": "Saved into the project. Run or load it from this path; its text is not repeated here.",
    });
    Ok((answer, path))
}

/// The most images one `view_image` call shows, and the longest side of what
/// it attaches: big enough to read UI text, small enough to stay under the
/// attachment limit.
const VIEW_IMAGE_MAX: usize = 12;
const VIEW_IMAGE_SIDE: u32 = 1600;

/// Look at image files: one is attached downscaled, several are tiled into a
/// numbered sheet. The page tools render web pages, so a PNG pointed at them
/// fails or shows nothing - this is the tool that opens a picture.
fn view_image(root: &Path, cancel: &AtomicBool, args: &Value) -> Result<Value> {
    if cancel.load(Ordering::SeqCst) {
        bail!("cancelled");
    }
    let mut raws: Vec<String> = args
        .get("paths")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    if let Some(one) = args.get("path").and_then(Value::as_str).filter(|value| !value.trim().is_empty()) {
        raws.insert(0, one.to_string());
    }
    if raws.is_empty() {
        bail!("name an image with path, or several with paths");
    }
    if raws.len() > VIEW_IMAGE_MAX {
        bail!("at most {VIEW_IMAGE_MAX} images per call - look at the rest in a second call");
    }
    let mut images = Vec::new();
    let mut shown = Vec::new();
    for raw in &raws {
        // Like a video, a picture may live outside the project; only the view
        // that gets attached is written, and that goes inside the project.
        let path = resolve_path(root, raw, true)?;
        if !path.is_file() {
            bail!("no image at {}", display_path(&path));
        }
        images.push(load_view_image(&path)?);
        shown.push(display_path(&path));
    }
    let (sheet, columns, rows) = if images.len() == 1 {
        let image = images.remove(0);
        let fitted = if image.width() > VIEW_IMAGE_SIDE || image.height() > VIEW_IMAGE_SIDE {
            image.resize(VIEW_IMAGE_SIDE, VIEW_IMAGE_SIDE, image::imageops::FilterType::Triangle)
        } else {
            image
        };
        (fitted.to_rgb8(), 1, 1)
    } else {
        tile_view_images(&images)
    };
    let dir = root.join(".hormachuelos").join("views");
    let dir = if fs::create_dir_all(&dir).is_ok() {
        dir
    } else {
        let fallback = std::env::temp_dir().join("hormachuelos").join("views");
        fs::create_dir_all(&fallback)?;
        fallback
    };
    let mut hasher = DefaultHasher::new();
    shown.hash(&mut hasher);
    for path in &shown {
        fs::metadata(path).and_then(|meta| meta.modified()).ok().hash(&mut hasher);
    }
    let out = dir.join(format!("view-{:016x}.jpg", hasher.finish()));
    let mut writer = std::io::BufWriter::new(fs::File::create(&out)?);
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 86).encode_image(&sheet)?;
    drop(writer);
    let legend = if shown.len() == 1 {
        format!("The image is \"{}\".", shown[0])
    } else {
        let names: Vec<String> = shown
            .iter()
            .enumerate()
            .map(|(index, path)| format!("{} = {}", index + 1, path))
            .collect();
        format!(
            "The {} images are tiled {} across and {} down, numbered left to right and top to bottom: {}.",
            shown.len(),
            columns,
            rows,
            names.join("; ")
        )
    };
    Ok(json!({
        "ok": true,
        "path": display_path(&out),
        "captured": shown[0],
        "images": shown.len(),
        "width": sheet.width(),
        "height": sheet.height(),
        "attachNote": format!("{legend} Look at the picture itself to judge it."),
    }))
}

/// Decode one picture: PNG and JPEG directly, anything else through ffmpeg.
fn load_view_image(path: &Path) -> Result<image::DynamicImage> {
    if let Ok(image) = image::open(path) {
        return Ok(image);
    }
    let Some(ffmpeg) = crate::video::find_ffmpeg() else {
        bail!(
            "{} is not a PNG or JPEG, and opening other formats needs ffmpeg ({})",
            display_path(path),
            crate::video::INSTALL_HINT
        );
    };
    let converted = std::env::temp_dir().join(format!("hormachuelos-view-{}.png", std::process::id()));
    let status = Command::new(ffmpeg)
        .args(["-v", "error", "-y", "-i"])
        .arg(path)
        .args(["-frames:v", "1"])
        .arg(&converted)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .context("run ffmpeg")?;
    if !status.success() {
        bail!("{} could not be opened as an image", display_path(path));
    }
    let image = image::open(&converted).with_context(|| format!("open {}", display_path(path)));
    let _ = fs::remove_file(&converted);
    image
}

/// Several pictures on one dark sheet, each fitted into an equal cell.
fn tile_view_images(images: &[image::DynamicImage]) -> (image::RgbImage, u32, u32) {
    let count = images.len() as u32;
    let columns = ((count as f64).sqrt().ceil() as u32).clamp(1, 4);
    let rows = count.div_ceil(columns);
    let gap = 8;
    let cell_w = (VIEW_IMAGE_SIDE - gap * (columns + 1)) / columns;
    // Cells take the tallest shape among the pictures, so none is squashed.
    let aspect = images
        .iter()
        .map(|image| image.height() as f64 / image.width().max(1) as f64)
        .fold(0.0_f64, f64::max)
        .clamp(0.3, 2.5);
    let cell_h = (cell_w as f64 * aspect).round() as u32;
    let width = columns * cell_w + gap * (columns + 1);
    let height = rows * cell_h + gap * (rows + 1);
    let mut sheet = image::RgbImage::from_pixel(width, height, image::Rgb([18, 18, 22]));
    for (index, image) in images.iter().enumerate() {
        let index = index as u32;
        let fitted = image.resize(cell_w, cell_h, image::imageops::FilterType::Triangle).to_rgb8();
        let x = gap + (index % columns) * (cell_w + gap) + (cell_w - fitted.width()) / 2;
        let y = gap + (index / columns) * (cell_h + gap) + (cell_h - fitted.height()) / 2;
        image::imageops::overlay(&mut sheet, &fitted, x as i64, y as i64);
    }
    (sheet, columns, rows)
}

/// Folder video sheets are written to, mirroring the screenshot folder: the
/// project keeps its own copy, and a drive root that refuses folders falls
/// back to the user's temp directory.
fn video_dir(ctx: &ToolRunContext) -> PathBuf {
    let preferred = ctx.root.join(".hormachuelos").join("videos");
    if fs::create_dir_all(&preferred).is_ok() {
        return preferred;
    }
    let fallback = std::env::temp_dir().join("hormachuelos").join("videos");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

/// Where a sheet goes: named for the clip and a key over the window and the
/// file's own stamp, so looking at the same clip and window again reads the
/// cached image instead of running ffmpeg.
fn sheet_path(
    dir: &Path,
    video: &Path,
    plan: &crate::video::FramePlan,
    probe: &crate::video::VideoProbe,
) -> PathBuf {
    let stem: String = video
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect();
    let stem = if stem.is_empty() {
        "clip".to_string()
    } else {
        stem
    };
    let mut hasher = DefaultHasher::new();
    video.to_string_lossy().to_ascii_lowercase().hash(&mut hasher);
    fs::metadata(video)
        .and_then(|meta| meta.modified())
        .ok()
        .hash(&mut hasher);
    (
        probe.duration_ms,
        probe.width,
        probe.height,
        plan.start_ms,
        plan.end_ms,
        plan.count,
        plan.columns(),
        plan.rows(),
        crate::video::TILE_WIDTH,
    )
        .hash(&mut hasher);
    dir.join(format!("{stem}-{:016x}.jpg", hasher.finish()))
}

/// Run a PowerShell script with no visible window, returning trimmed stdout.
/// `-STA` is required for the Windows Forms clipboard and file dialogs.
pub fn run_powershell(script: &str, cwd: &Path) -> Result<String> {
    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
    ])
    .current_dir(cwd)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().context("spawn hidden powershell")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        bail!(
            "{}",
            stderr.trim().chars().take(600).collect::<String>()
        );
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Run an AppleScript and hand back its trimmed output (macOS dialogs and the
/// clipboard, where Windows uses PowerShell and Windows Forms).
#[cfg(target_os = "macos")]
fn run_osascript(script: &str) -> Result<String> {
    let output = Command::new("osascript")
        .args(["-e", script])
        .output()
        .context("run osascript")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        // Cancel in a dialog is error -128: an empty answer, not a failure.
        if stderr.contains("-128") {
            return Ok(String::new());
        }
        bail!("{}", stderr.trim().chars().take(600).collect::<String>());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// An AppleScript string literal.
#[cfg(target_os = "macos")]
fn as_quote(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Put an image file on the clipboard so it can be pasted elsewhere.
pub fn copy_image_to_clipboard(path: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let kind = if display_path(path).to_lowercase().ends_with(".png") { "«class PNGf»" } else { "JPEG picture" };
        run_osascript(&format!(
            "set the clipboard to (read (POSIX file {}) as {kind})",
            as_quote(&display_path(path))
        ))?;
        return Ok(());
    }
    // Linux: wl-copy on a Wayland desktop, xclip on X11, fed the file itself.
    #[cfg(target_os = "linux")]
    {
        let mime = if display_path(path).to_lowercase().ends_with(".png") { "image/png" } else { "image/jpeg" };
        let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let (program, args): (&str, Vec<&str>) = if wayland {
            ("wl-copy", vec!["--type", mime])
        } else {
            ("xclip", vec!["-selection", "clipboard", "-t", mime, "-i"])
        };
        let file = fs::File::open(path).with_context(|| format!("open {}", display_path(path)))?;
        let status = match Command::new(program).args(&args).stdin(file).status() {
            Ok(status) => status,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let package = if wayland { "wl-clipboard" } else { "xclip" };
                anyhow::bail!("copying an image needs {program} - install it with `sudo apt install {package}`")
            }
            Err(error) => return Err(error).context("copy image"),
        };
        if !status.success() {
            anyhow::bail!("{program} could not copy the image");
        }
        return Ok(());
    }
    #[allow(unreachable_code)]
    {
    let shown = ps_single_quote(&display_path(path));
    let script = format!(
        "$ErrorActionPreference='Stop'; \
         Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \
         $img=[System.Drawing.Image]::FromFile('{shown}'); \
         [System.Windows.Forms.Clipboard]::SetImage($img); \
         $img.Dispose(); \
         Write-Output 'copied'"
    );
    let cwd = path.parent().unwrap_or_else(|| Path::new("."));
    run_powershell(&script, cwd)?;
    Ok(())
    }
}

/// Ask the user where to save a copy of an image, re-encoding to match the
/// chosen extension. Returns the destination, or `None` when cancelled.
pub fn save_image_as(path: &Path, suggested_name: &str) -> Result<Option<String>> {
    #[cfg(target_os = "macos")]
    {
        let chosen = run_osascript(&format!(
            "POSIX path of (choose file name with prompt \"Save image\" default name {})",
            as_quote(suggested_name)
        ))?;
        if chosen.is_empty() {
            return Ok(None);
        }
        fs::copy(path, &chosen).with_context(|| format!("save {chosen}"))?;
        return Ok(Some(chosen));
    }
    #[cfg(target_os = "linux")]
    {
        let Some(chosen) = crate::folders::linux_choose(
            crate::folders::Pick::Save(suggested_name.to_string()),
            "Save image",
        )?
        .into_iter()
        .next() else {
            return Ok(None);
        };
        let chosen = chosen.trim().to_string();
        fs::copy(path, &chosen).with_context(|| format!("save {chosen}"))?;
        return Ok(Some(chosen));
    }
    #[allow(unreachable_code)]
    let shown = ps_single_quote(&display_path(path));
    let name = ps_single_quote(suggested_name);
    let script = format!(
        "$ErrorActionPreference='Stop'; \
         Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \
         $dlg=New-Object System.Windows.Forms.SaveFileDialog; \
         $dlg.Title='Save image'; \
         $dlg.Filter='PNG image (*.png)|*.png|JPEG image (*.jpg)|*.jpg|All files (*.*)|*.*'; \
         $dlg.FileName='{name}'; \
         $dlg.OverwritePrompt=$true; \
         $owner=New-Object System.Windows.Forms.Form; \
         $owner.TopMost=$true; \
         $choice=$dlg.ShowDialog($owner); \
         if ($choice -eq [System.Windows.Forms.DialogResult]::OK) {{ \
           $img=[System.Drawing.Image]::FromFile('{shown}'); \
           $ext=[System.IO.Path]::GetExtension($dlg.FileName).ToLower(); \
           if ($ext -eq '.jpg' -or $ext -eq '.jpeg') {{ \
             $fmt=[System.Drawing.Imaging.ImageFormat]::Jpeg \
           }} else {{ \
             $fmt=[System.Drawing.Imaging.ImageFormat]::Png \
           }}; \
           $img.Save($dlg.FileName, $fmt); \
           $img.Dispose(); \
           Write-Output $dlg.FileName \
         }}"
    );
    let cwd = path.parent().unwrap_or_else(|| Path::new("."));
    let output = run_powershell(&script, cwd)?;
    let saved = output.trim();
    if saved.is_empty() {
        Ok(None)
    } else {
        Ok(Some(saved.to_string()))
    }
}

pub fn save_text_as(text: &str, suggested_name: &str, title: &str) -> Result<Option<String>> {
    save_bytes_as(text.as_bytes(), suggested_name, title)
}

/// `save_text_as` for a file the app made that isn't text (a Word document).
pub fn save_bytes_as(bytes: &[u8], suggested_name: &str, title: &str) -> Result<Option<String>> {
    let name: String = Path::new(suggested_name)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "export.txt".to_string());
    let Some(chosen) = ask_save_path(&name, title)? else {
        return Ok(None);
    };
    fs::write(&chosen, bytes).with_context(|| format!("save {chosen}"))?;
    Ok(Some(chosen))
}

/// The system's "Save as" dialog: the path the user chose, or `None`.
fn ask_save_path(name: &str, title: &str) -> Result<Option<String>> {
    #[cfg(target_os = "macos")]
    {
        let chosen = run_osascript(&format!(
            "POSIX path of (choose file name with prompt {} default name {})",
            as_quote(title),
            as_quote(name)
        ))?;
        return Ok(Some(chosen).filter(|path| !path.is_empty()));
    }
    #[cfg(target_os = "linux")]
    {
        let chosen = crate::folders::linux_choose(crate::folders::Pick::Save(name.to_string()), title)?;
        return Ok(chosen.into_iter().next().filter(|path| !path.is_empty()));
    }
    #[allow(unreachable_code)]
    {
        // The file's own ending leads the type list, so the dialog keeps it.
        let ext: String = Path::new(name)
            .extension()
            .map(|ext| ext.to_string_lossy().chars().filter(char::is_ascii_alphanumeric).collect())
            .unwrap_or_default();
        let filter = if ext.is_empty() {
            "All files (*.*)|*.*".to_string()
        } else {
            format!("{} file (*.{ext})|*.{ext}|All files (*.*)|*.*", ext.to_uppercase())
        };
        let script = format!(
            "$ErrorActionPreference='Stop'; \
             Add-Type -AssemblyName System.Windows.Forms; \
             $dlg=New-Object System.Windows.Forms.SaveFileDialog; \
             $dlg.Title='{}'; \
             $dlg.Filter='{filter}'; \
             $dlg.FileName='{}'; \
             $dlg.OverwritePrompt=$true; \
             $owner=New-Object System.Windows.Forms.Form; \
             $owner.TopMost=$true; \
             if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $dlg.FileName }}",
            ps_single_quote(title),
            ps_single_quote(name)
        );
        let output = run_powershell(&script, &std::env::temp_dir())?;
        let saved = output.trim();
        Ok(Some(saved.to_string()).filter(|path| !path.is_empty()))
    }
}

/// Native "attach files" dialog: multi-select, any file type. Returns the
/// chosen paths, or an empty list when the user cancels.
pub fn pick_files() -> Result<Vec<String>> {
    #[cfg(target_os = "macos")]
    {
        let chosen = run_osascript(
            "set picked to choose file with prompt \"Attach files\" with multiple selections allowed\n\
             set out to \"\"\n\
             repeat with f in picked\n\
             set out to out & POSIX path of f & linefeed\n\
             end repeat\n\
             return out",
        )?;
        return Ok(chosen.lines().map(str::trim).filter(|line| !line.is_empty()).map(str::to_string).collect());
    }
    #[cfg(target_os = "linux")]
    {
        return crate::folders::linux_choose(crate::folders::Pick::Files, "Attach files");
    }
    #[allow(unreachable_code)]
    let script = "$ErrorActionPreference='Stop'; \
         Add-Type -AssemblyName System.Windows.Forms; \
         $dlg=New-Object System.Windows.Forms.OpenFileDialog; \
         $dlg.Title='Attach files'; \
         $dlg.Filter='All files (*.*)|*.*'; \
         $dlg.Multiselect=$true; \
         $dlg.CheckFileExists=$true; \
         $owner=New-Object System.Windows.Forms.Form; \
         $owner.TopMost=$true; \
         $choice=$dlg.ShowDialog($owner); \
         if ($choice -eq [System.Windows.Forms.DialogResult]::OK) { \
           foreach ($f in $dlg.FileNames) { Write-Output $f } \
         }";
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let output = run_powershell(script, &cwd)?;
    Ok(output
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect())
}

fn grep_walk(root: &Path, query: &str, filter: Option<String>) -> Result<Value> {
    grep_walk_with_budget(root, query, filter, GREP_MAX_SCAN)
}

/// The same search with the scan budget handed in, so a test can spend it on a
/// small tree instead of building twenty thousand files.
fn grep_walk_with_budget(
    root: &Path,
    query: &str,
    filter: Option<String>,
    max_scan: usize,
) -> Result<Value> {
    let walker = walkdir::WalkDir::new(root)
        .max_depth(12)
        .into_iter()
        .filter_entry(|e| !is_ignored_dir(e));
    let mut matches = Vec::new();
    let mut scanned = 0usize;
    let lower_query = query.to_ascii_lowercase();
    for entry in walker {
        // One unreadable folder (ACLs, a locked path) must never take the whole
        // search down: skip it and keep walking the rest of the tree.
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        if scanned >= max_scan {
            return Ok(json!({ "ok": true, "matches": matches, "truncated": true }));
        }
        scanned += 1;
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if metadata.len() > 1_000_000 {
            continue;
        }
        let path = entry.path();
        let rel_path = path.strip_prefix(root).unwrap_or(path);
        let rel_name = rel_path.to_string_lossy().replace('\\', "/");
        if let Some(f) = &filter {
            if !simple_wildcard(&rel_name, f) {
                continue;
            }
        }
        if let Ok(content) = fs::read_to_string(path) {
            for (idx, line) in content.lines().enumerate() {
                if line.to_ascii_lowercase().contains(&lower_query) {
                    matches.push(json!({
                        "file": rel_name,
                        "line": idx + 1,
                        "text": line.trim().chars().take(240).collect::<String>()
                    }));
                    if matches.len() >= MAX_GREP_MATCHES {
                        return Ok(json!({ "ok": true, "matches": matches, "truncated": true }));
                    }
                }
            }
        }
    }
    Ok(json!({ "ok": true, "matches": matches }))
}

fn simple_wildcard(haystack: &str, pattern: &str) -> bool {
    let p = pattern.trim_start_matches("./");
    if p == "*" {
        return true;
    }
    if let Some(suffix) = p.strip_prefix("*.") {
        return haystack.ends_with(&format!(".{suffix}"));
    }
    haystack == p
}

fn is_ignored_dir(entry: &walkdir::DirEntry) -> bool {
    if !entry.file_type().is_dir() {
        return false;
    }
    matches!(
        entry.file_name().to_string_lossy().as_ref(),
        "node_modules"
            | ".git"
            | ".hormachuelos"
            | "target"
            | "dist"
            | "build"
            | "__pycache__"
            | ".venv"
            | "venv"
            // System and tool caches. A search rooted at the home folder used
            // to spend minutes inside AppData or the Rust toolchain before it
            // returned anything.
            | "AppData"
            | ".cache"
            | ".cargo"
            | ".rustup"
            | ".npm"
            | ".pnpm-store"
            | ".gradle"
            | ".m2"
            | ".local"
            | ".next"
            | ".nuxt"
            | ".output"
            | ".svelte-kit"
            | ".terraform"
            | "Pods"
            | "coverage"
            | "vendor"
    )
}

/// How many matches a glob reports, and how many entries it looks at before it
/// gives up. The scan budget keeps a broad pattern (`**/name*`) over a big tree
/// from running for minutes.
const GLOB_MAX_RESULTS: usize = 500;
const GLOB_MAX_SCAN: usize = 50_000;

/// The deepest folder named before a pattern's first wildcard, so
/// `src/components/**/*.ts` walks `src/components` instead of the whole
/// project. An empty path means "start at the search root".
fn glob_literal_dir(pattern: &str) -> PathBuf {
    let head = match pattern.find(['*', '?', '[']) {
        Some(cut) => &pattern[..cut],
        None => pattern,
    };
    match head.rfind(['/', '\\']) {
        Some(index) => PathBuf::from(&head[..=index]),
        None => PathBuf::new(),
    }
}

/// A pattern that ends in a bare `**` means "everything inside"; give it a
/// trailing `*` so open-ended searches match files and folders alike.
fn finish_open_pattern(pattern: &str) -> String {
    let trimmed = pattern.trim_end_matches(['/', '\\']);
    let open = trimmed == "**" || trimmed.ends_with("/**") || trimmed.ends_with("\\**");
    if open {
        format!("{trimmed}/*")
    } else {
        pattern.to_string()
    }
}

/// Find files by glob pattern with a bounded walk: it starts at the deepest
/// folder the pattern names, prunes dependency and cache folders, and stops at
/// a scan budget, so a search can never look stuck.
fn glob_search(
    root: &Path,
    pattern: &str,
    full: bool,
    cancel: &AtomicBool,
) -> Result<(Vec<String>, bool)> {
    glob_search_with_limits(root, pattern, full, cancel, GLOB_MAX_RESULTS, GLOB_MAX_SCAN)
}

fn glob_search_with_limits(
    root: &Path,
    pattern: &str,
    full: bool,
    cancel: &AtomicBool,
    max_results: usize,
    max_scan: usize,
) -> Result<(Vec<String>, bool)> {
    let pattern = finish_open_pattern(pattern);
    let absolute = Path::new(&pattern).is_absolute();
    let walk_base = if absolute {
        glob_literal_dir(&pattern)
    } else {
        root.join(glob_literal_dir(&pattern))
    };
    let matcher =
        glob::Pattern::new(&pattern).map_err(|error| anyhow!("invalid glob pattern: {error}"))?;
    let options = glob::MatchOptions {
        // The same rule `glob::glob` uses: `*` stops at a path separator, only
        // `**` crosses folders.
        require_literal_separator: true,
        ..glob::MatchOptions::new()
    };
    let lowered = pattern.to_ascii_lowercase();
    let walker = walkdir::WalkDir::new(&walk_base)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if !is_ignored_dir(entry) {
                return true;
            }
            // Naming the folder means the search wants it, e.g.
            // `node_modules/**/package.json`.
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            lowered.split(['/', '\\']).any(|part| part == name)
        });
    let canonical_root = fs::canonicalize(root).ok();
    let mut matches = Vec::new();
    let mut scanned = 0usize;
    let mut truncated = false;
    for entry in walker {
        if cancel.load(Ordering::SeqCst) {
            bail!("cancelled");
        }
        // Protected folders surface as per-entry errors; skip them so a single
        // denied directory cannot fail the whole search.
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        // The walk root is the folder searches start in, not a result.
        if entry.depth() == 0 {
            continue;
        }
        if scanned >= max_scan {
            truncated = true;
            break;
        }
        scanned += 1;
        let path = entry.path();
        let hit = if absolute {
            matcher.matches_with(&path.to_string_lossy(), options)
        } else {
            match path.strip_prefix(root) {
                Ok(relative) => matcher.matches_with(&relative.to_string_lossy(), options),
                Err(_) => false,
            }
        };
        if !hit {
            continue;
        }
        // Keep glob inside the workspace unless the user opted into full access.
        if !full {
            if let Some(base) = &canonical_root {
                let inside = fs::canonicalize(path)
                    .map(|real| real.starts_with(base))
                    .unwrap_or(false);
                if !inside {
                    continue;
                }
            }
        }
        let shown = path.strip_prefix(root).unwrap_or(path);
        matches.push(display_path(shown).replace('\\', "/"));
        if matches.len() >= max_results {
            truncated = true;
            break;
        }
    }
    Ok((matches, truncated))
}

/// The part of a failed command's output worth reporting first.
///
/// A test runner prints its passing checks before the failing one, so taking the
/// head of stdout hands back "PASS ..." underneath a red error label. Prefer
/// stderr; failing that, start at the first line that reads like the failure
/// (keeping a little context); failing that, report the tail of the output.
fn failure_reason(stdout: &str, stderr: &str) -> String {
    const LIMIT: usize = 4000;
    let stderr_trimmed = stderr.trim();
    if !stderr_trimmed.is_empty() {
        return stderr_trimmed.chars().take(LIMIT).collect();
    }
    let lines: Vec<&str> = stdout.lines().filter(|line| !line.trim().is_empty()).collect();
    if lines.is_empty() {
        return String::new();
    }
    let looks_like_failure = |line: &str| {
        let lower = line.to_ascii_lowercase();
        [
            "fail",
            "error",
            "exception",
            "traceback",
            "assert",
            "unhandled",
            "not found",
            "cannot",
        ]
        .iter()
        .any(|needle| lower.contains(needle))
    };
    match lines.iter().position(|line| looks_like_failure(line)) {
        // A tool card shows only the first line of the message, so the failing
        // line has to lead; the untouched output follows for the detail panel
        // and for the model, which is why nothing is dropped here.
        Some(at) if at > 0 => format!("{}\n{}", lines[at], lines.join("\n"))
            .chars()
            .take(LIMIT)
            .collect(),
        Some(_) => lines.join("\n").chars().take(LIMIT).collect(),
        // Nothing reads like a failure: the tail is the best guess.
        None => lines[lines.len().saturating_sub(20)..]
            .join("\n")
            .chars()
            .take(LIMIT)
            .collect(),
    }
}

/// Wait for a pipe reader to reach end-of-file, but never longer than
/// `PIPE_DRAIN_GRACE`. A reader still stuck on a pipe some grandchild holds
/// open is left to end on its own: it owns only a capped buffer, and
/// abandoning one thread is cheaper than stranding the run on a join.
pub fn wait_for_drain(done: &Receiver<()>) {
    let _ = done.recv_timeout(PIPE_DRAIN_GRACE);
}

/// Kill a child and everything it started.
///
/// `Child::kill` ends only the process itself. The dev server a `npm run dev`
/// left behind keeps the port, the CPU, and the pipes, so Stop takes the whole
/// tree down and then reaps the direct child.
pub fn kill_tree(child: &mut Child) -> Option<ExitStatus> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let pid = child.id().to_string();
        let mut taskkill = Command::new("taskkill");
        taskkill
            .args(["/PID", &pid, "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = taskkill.status();
    }
    // The command runs in its own process group: end the whole group.
    #[cfg(unix)]
    kill_group(child.id());
    let _ = child.kill();
    child.wait().ok()
}

/// Tie a hidden helper process (a headless browser) to the app's life: on
/// Windows it joins a job that Windows ends, with everything it started, the
/// moment the app exits or crashes. Without it, a capture cut off by a restart
/// or an update left the browser rendering at full CPU for hours (10 Dec 2026).
/// Elsewhere this does nothing; Stop and the deadlines still end the tree.
pub fn tie_to_app(child: &Child) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::AssignProcessToJobObject;
        if let Some(job) = app_job() {
            // SAFETY: the child's handle is valid while `child` lives. A refusal
            // only means the helper is not tied; the deadlines still end it.
            unsafe {
                let _ = AssignProcessToJobObject(
                    HANDLE(job as *mut std::ffi::c_void),
                    HANDLE(child.as_raw_handle() as *mut std::ffi::c_void),
                );
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = child;
}

/// The job `tie_to_app` puts helpers in, made once. Its handle is never closed,
/// so Windows closes it - and ends every process in it - only when the app exits.
#[cfg(target_os = "windows")]
fn app_job() -> Option<usize> {
    use std::sync::OnceLock;
    use windows::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    static JOB: OnceLock<Option<usize>> = OnceLock::new();
    *JOB.get_or_init(|| {
        // SAFETY: plain Win32 calls on a job made here; the info struct
        // outlives the call that reads it.
        unsafe {
            let job = CreateJobObjectW(None, None).ok()?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .ok()?;
            Some(job.0 as usize)
        }
    })
}

/// SIGKILL a whole process group on macOS and Linux. A direct call, not the
/// `kill` command: procps `kill -KILL -<group>` (Linux) exits 0 and kills nothing.
#[cfg(unix)]
pub fn kill_group(group: u32) {
    // 0 and 1 would mean this app's own group and init.
    if group > 1 {
        // SAFETY: killpg only sends a signal; a group that is gone just returns an error.
        unsafe { libc::killpg(group as libc::pid_t, libc::SIGKILL) };
    }
}

/// The longest a foreground command may run. Passed through `timeoutSecs` so a
/// long render, encode or suite can finish inside one call; capped at an hour.
pub const MAX_COMMAND_TIMEOUT_CAP_SECS: u64 = 3600;

fn command_timeout(requested: Option<u64>) -> Duration {
    Duration::from_secs(
        requested
            .unwrap_or(MAX_COMMAND_TIMEOUT_SECS)
            .clamp(1, MAX_COMMAND_TIMEOUT_CAP_SECS),
    )
}

pub fn run_hidden_shell(
    ctx: &ToolRunContext,
    command: &str,
    git: bool,
    timeout_secs: Option<u64>,
) -> Result<Value> {
    run_shell_command(
        &ctx.root,
        ctx.on_console_line.clone(),
        &ctx.cancel,
        command,
        git,
        timeout_secs,
    )
}

/// What a finished command left behind, whatever its exit code.
pub struct RawRun {
    /// `None` when the command was stopped at the five-minute limit.
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Run a PowerShell command to its end and hand back its output as-is, a
/// failing exit included: a checker's non-zero exit is its answer, not an
/// error to raise.
pub fn run_shell_raw(root: &Path, cancel: &Arc<AtomicBool>, command: &str) -> Result<RawRun> {
    run_shell_collect(root, None, cancel, command, false, command_timeout(None))
}

/// Windows PowerShell 5.1 turns a program's stderr into error records once it is
/// redirected (`git push 2>&1`), and then exits 1 although the program exited 0:
/// git's progress lines made every push read as a failure, and the agent spent
/// turns explaining it away (Oct 12). When the last statement failed only that
/// way - the program's own exit code is 0 and the newest error is that record -
/// the command counts as the success it was. A cmdlet that really failed, or a
/// program with a non-zero exit, still fails. On its own line, so a trailing
/// `# comment` in the command cannot swallow it.
fn trust_native_exit(command: &str, git: bool) -> String {
    if !cfg!(target_os = "windows") || git {
        return command.to_string();
    }
    format!(
        "{command}\nif (-not $? -and $LASTEXITCODE -eq 0 -and $Error.Count -gt 0 -and \
         $Error[0].FullyQualifiedErrorId -eq 'NativeCommandError') {{ exit 0 }}"
    )
}

/// What the model reads when a whole-drive search is refused: the places to
/// look instead, so it corrects itself in one step.
const WHOLE_DRIVE_REFUSAL: &str = "Not run: this searches a whole drive, which takes many minutes \
     and hits the five-minute cut-off. To find a program, check PATH first (`where.exe java`, \
     `java -version`), then its environment variable (`$env:JAVA_HOME`), then the usual install \
     folders one or two levels deep: `C:\\Program Files`, `C:\\Program Files (x86)`, \
     `$env:LOCALAPPDATA\\Programs`, `$env:USERPROFILE\\scoop` (on a Mac: `which`, /Applications, \
     /opt/homebrew, /usr/local). To find a file, search inside the folder it belongs in.";

/// The local address a dev server printed ("Local: http://localhost:5173/"),
/// so the built-in browser can open it by itself. Colour codes are stripped
/// first: Vite prints the port in bold. Only loopback addresses count.
pub(crate) fn dev_server_url(output: &str) -> Option<String> {
    let mut plain = String::with_capacity(output.len());
    let mut chars = output.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // ESC [ ... final byte: a colour or cursor code.
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(code) = chars.next() {
                    if ('@'..='~').contains(&code) {
                        break;
                    }
                }
            }
            continue;
        }
        plain.push(c);
    }
    for host in ["http://localhost:", "http://127.0.0.1:", "https://localhost:", "https://127.0.0.1:"] {
        let Some(at) = plain.find(host) else { continue };
        let rest = &plain[at + host.len()..];
        let port: String = rest.chars().take_while(char::is_ascii_digit).collect();
        if port.is_empty() || port.len() > 5 {
            continue;
        }
        let path: String = rest[port.len()..]
            .chars()
            .take_while(|c| c.is_ascii_graphic() && !matches!(c, '"' | '\'' | ')' | ']' | '>' | ','))
            .collect();
        let path = if path.starts_with('/') { path } else { "/".to_string() };
        return Some(format!("{host}{port}{path}"));
    }
    None
}

/// Tell the page a dev server is up, so the built-in browser opens it. The
/// chat rides along: only the chat on screen may open the panel.
fn announce_dev_server(ctx: &ToolRunContext, result: &Value) {
    let (Some(app), Some(output)) = (ctx.app.as_ref(), result.get("output").and_then(Value::as_str)) else {
        return;
    };
    if let Some(url) = dev_server_url(output) {
        use tauri::Emitter;
        let _ = app.emit("dev-server-url", json!({ "url": url, "session": ctx.session_id }));
    }
}

/// Whether a command starts an Android emulator itself (`emulator -avd x`,
/// `Start-Process ...\emulator.exe -ArgumentList '-avd','x'`, `emulator @x`).
/// Its window then opens outside the app, beside the Device tab that should
/// hold it (Dec 11: a chat did this while the AI's device tools were off).
/// Listing them (`emulator -list-avds`) still runs.
fn starts_android_emulator(command: &str) -> bool {
    let lower = command.to_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | '(' | ')' | '"' | '\'' | '=' | ';' | '|' | '&'))
        .filter(|token| !token.is_empty())
        .collect();
    let emulator = tokens.iter().any(|token| {
        let name = token.rsplit(['\\', '/']).next().unwrap_or(token);
        name == "emulator" || name == "emulator.exe"
    });
    let picks_one = tokens.iter().any(|token| {
        *token == "-avd" || token.strip_prefix('@').is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_alphanumeric()))
    });
    emulator && picks_one
}

fn emulator_refusal(device_tools: bool) -> &'static str {
    if device_tools {
        "Not run: an emulator started from a command opens in its own window outside the app. Use device_open instead: it starts the phone inside the Device tab of the side panel, where the user watches it, then device_do and device_screenshot drive it. adb commands to an emulator that is already running are fine."
    } else {
        "Not run: an emulator started from a command opens in its own window outside the app. The app runs phones inside the Device tab of the side panel, but its device tools are off for the AI. Tell the user to turn on Settings > Devices > \"Let the AI use devices\" (or to press Open on the phone in the Device tab themselves), then ask again."
    }
}

/// Whether a command searches a whole drive recursively: `Get-ChildItem C:\
/// -Recurse`, `dir C:\java.exe /s`, `where /r C:\ java`, `find / -name x`,
/// `EnumerateFiles('C:\', '*', 'AllDirectories')`. A client's chat once sat for
/// five minutes on one of these, looking for Java (Oct 16). Each statement of
/// the command is judged alone, so `cd C:\; gci src -Recurse` still runs, and a
/// shallow `-Depth` of up to 3 is allowed - it ends in seconds.
fn searches_whole_drive(command: &str) -> bool {
    let lower = command
        .to_lowercase()
        .replace("${env:systemdrive}", "c:")
        .replace("$env:systemdrive", "c:")
        .replace("$env:homedrive", "c:")
        .replace("%systemdrive%", "c:")
        .replace("%homedrive%", "c:");
    lower
        .split(['\n', ';', '|', '&'])
        .any(|statement| {
            let tokens: Vec<&str> = statement
                .split(|c: char| c.is_whitespace() || matches!(c, ',' | '(' | ')' | '"' | '\'' | '='))
                .filter(|token| !token.is_empty())
                .collect();
            let finds = tokens.iter().any(|token| *token == "find" || *token == "tree");
            let recursive = finds
                || tokens.iter().any(|token| {
                    matches!(
                        *token,
                        "-recurse" | "-recurse:$true" | "-r" | "/s" | "/r" | "--recursive" | "alldirectories"
                    )
                });
            if !recursive || shallow_depth(&tokens) {
                return false;
            }
            tokens.iter().any(|token| {
                let token = token.strip_prefix("-path:").unwrap_or(token);
                drive_root(token) || (finds && matches!(token, "/" | "/*"))
            })
        })
}

/// `-Depth 2`: a bounded walk, quick even from a drive root.
fn shallow_depth(tokens: &[&str]) -> bool {
    tokens.windows(2).any(|pair| {
        pair[0] == "-depth" && pair[1].parse::<u32>().map(|depth| depth <= 3).unwrap_or(false)
    })
}

/// `c:`, `c:\`, `c:/`, `c:\*`, or one name or pattern at the root (`c:\java.exe`,
/// `c:\*.exe`), which `dir /s` searches the whole drive for. A folder at the
/// root (`c:\users`, `c:\program files`) is not the whole drive.
fn drive_root(token: &str) -> bool {
    let bytes = token.as_bytes();
    if bytes.len() < 2 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return false;
    }
    let rest = token[2..].trim_start_matches(['\\', '/']);
    if rest.is_empty() || rest.chars().all(|c| c == '*') {
        return true;
    }
    !rest.contains(['\\', '/']) && rest.contains(['.', '*', '?'])
}

/// The command runner itself. It takes what a command needs - a working
/// directory, a console callback, the run's cancel flag - instead of the whole
/// tool context, so it can be exercised without a window.
fn run_shell_command(
    root: &Path,
    console: Option<Arc<ConsoleLineCallback>>,
    cancel: &Arc<AtomicBool>,
    command: &str,
    git: bool,
    timeout_secs: Option<u64>,
) -> Result<Value> {
    let timeout = command_timeout(timeout_secs);
    let run = run_shell_collect(root, console, cancel, command, git, timeout)?;
    let Some(code) = run.exit_code else {
        bail!(
            "command timed out after {}s and was stopped - do not run the same wait again. A dev \
             server or a watcher belongs in run_command with background: true; a long build, \
             render or suite reruns with a bigger timeoutSecs",
            timeout.as_secs()
        );
    };
    if code != 0 {
        // Some failures (notably PowerShell scripts that `exit 1` silently)
        // print only to stdout; report whichever stream carries the reason.
        let reason = failure_reason(&run.stdout, &run.stderr);
        bail!("exit {code}: {reason}");
    }
    Ok(json!({
        "ok": true,
        "exitCode": code,
        // Bounded already by append_capped - head, marker and verdict tail.
        "stdout": run.stdout,
        // stderr keeps its end: a failure's reason prints last.
        "stderr": run
            .stderr
            .chars()
            .rev()
            .take(4_000)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<String>()
    }))
}

/// Run a command to its end (or to the time limit) and collect both streams.
/// Only a cancel is an error here; what the exit code means is the caller's.
fn run_shell_collect(
    root: &Path,
    console: Option<Arc<ConsoleLineCallback>>,
    cancel: &Arc<AtomicBool>,
    command: &str,
    git: bool,
    timeout: Duration,
) -> Result<RawRun> {
    let command = &trust_native_exit(command, git);
    let (program, args) = shell_program(command, git);
    let mut cmd = Command::new(&program);
    // cmd.exe reads its own command line and knows no \" escapes: passed as a
    // normal argument, `git commit -F "C:\...\msg.txt"` reached git with the
    // quotes still on the path and every git_commit failed (Oct 12). The
    // command goes to cmd exactly as written instead.
    #[cfg(target_os = "windows")]
    if program == "cmd" {
        use std::os::windows::process::CommandExt;
        cmd.arg("/C").raw_arg(command);
    } else {
        cmd.args(&args);
    }
    #[cfg(not(target_os = "windows"))]
    cmd.args(&args);
    cmd.current_dir(root)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    own_process_group(&mut cmd);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().context("spawn hidden process")?;

    let stdout = child.stdout.take().context("stdout")?;
    let stderr = child.stderr.take().context("stderr")?;
    let cancel = cancel.clone();
    let console_out = console.clone();
    let console_err = console;
    let collected_out: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let collected_err: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));

    let out_sink = collected_out.clone();
    let (out_done_tx, out_done) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        read_stream(stdout, "stdout", console_out, &out_sink);
        let _ = out_done_tx.send(());
    });
    let err_sink = collected_err.clone();
    let (err_done_tx, err_done) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        read_stream(stderr, "stderr", console_err, &err_sink);
        let _ = err_done_tx.send(());
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            kill_tree(&mut child);
            bail!("cancelled");
        }
        if Instant::now() > deadline {
            kill_tree(&mut child);
            break None;
        }
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => bail!("wait failed: {e}"),
        }
    };
    // The command has exited; its readers get a moment to hand over what is
    // still in the pipe, then the result is read as-is. A grandchild holding
    // the pipe open delays nothing.
    wait_for_drain(&out_done);
    wait_for_drain(&err_done);

    let stdout = String::from_utf8_lossy(&collected_out.lock().unwrap()).into_owned();
    let stderr = String::from_utf8_lossy(&collected_err.lock().unwrap()).into_owned();
    Ok(RawRun {
        exit_code: status.map(|status| status.code().unwrap_or(-1)),
        timed_out: status.is_none(),
        stdout,
        stderr,
    })
}

/// How much of an over-cap output's start is kept. The rest of the budget goes
/// to the end: renders, builds and suites print their verdict last, and a
/// first-50KB fill hid exactly those lines while keeping the progress noise.
const OUTPUT_HEAD_BYTES: usize = 8_000;

/// Append while keeping `sink` under the cap: over it, the middle goes and a
/// marker says so, so the head (how it started) and the tail (the verdict -
/// "wrote x.mp4", "verify ok", FAILURES) both survive.
fn append_capped(sink: &mut Vec<u8>, chunk: &[u8]) {
    sink.extend_from_slice(chunk);
    if sink.len() > MAX_COMMAND_OUTPUT_BYTES {
        let marker = b"\n[... middle of output omitted ...]\n";
        let excess = sink.len() - MAX_COMMAND_OUTPUT_BYTES;
        let cut = OUTPUT_HEAD_BYTES.min(sink.len().saturating_sub(marker.len()));
        sink.splice(cut..cut + excess, marker.iter().copied());
    }
}

fn read_stream<R: Read + Send>(
    mut reader: R,
    stream: &str,
    console: Option<Arc<ConsoleLineCallback>>,
    sink: &Arc<Mutex<Vec<u8>>>,
) {
    let mut pending = String::new();
    let mut chunk = [0u8; 4096];
    loop {
        let n = match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        let text = String::from_utf8_lossy(&chunk[..n]);
        append_capped(&mut sink.lock().unwrap(), &chunk[..n]);
        pending.push_str(&text);
        while let Some(idx) = pending.find('\n') {
            let line: String = pending.drain(..=idx).collect();
            let line = line.trim_end_matches(['\r', '\n']);
            if let Some(cb) = &console {
                cb(stream, line);
            }
        }
    }
    if !pending.trim().is_empty() {
        if let Some(cb) = &console {
            cb(stream, pending.trim_end());
        }
    }
}

fn push_console(ctx: &ToolRunContext, stream: &str, chunk: &[u8], sink: &mut Vec<u8>) {
    append_capped(sink, chunk);
    if let Some(cb) = &ctx.on_console_line {
        let text = String::from_utf8_lossy(chunk);
        for line in text.lines() {
            cb(stream, line);
        }
    }
}



#[cfg(all(test, target_os = "windows"))]
mod tie_to_app_tests {
    use super::*;
    use std::os::windows::io::AsRawHandle;
    use windows::core::BOOL;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::IsProcessInJob;

    /// A tied helper sits in the app's kill-on-exit job, so a capture cut off
    /// by an app restart cannot leave it running.
    #[test]
    fn a_tied_helper_joins_the_kill_on_exit_job() {
        let mut child = Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .expect("ping starts");
        tie_to_app(&child);
        let job = app_job().expect("the job is made");
        let mut inside = BOOL(0);
        // SAFETY: both handles are alive for the call.
        unsafe {
            IsProcessInJob(
                HANDLE(child.as_raw_handle() as *mut std::ffi::c_void),
                Some(HANDLE(job as *mut std::ffi::c_void)),
                &mut inside,
            )
            .expect("IsProcessInJob answers");
        }
        kill_tree(&mut child);
        assert!(inside.as_bool(), "the helper should be in the app's job");
    }
}



