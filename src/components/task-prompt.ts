// "Improve" for every request that is not a film: a website, a bug fix, an
// app, or any other change to a project. Like the video version
// (video-prompt.ts), the user's own words stay first and unchanged, and the
// details go below them - each one something the run can be held to, and most
// of them what the app checks by itself before the run may call itself done
// (agent.rs: the project check, the saved-files check, the page check, the
// tests). The proof badge under the answer then shows which passed.

/** The marker line the improved prompt opens its details with. */
export const TASK_DETAILS_HEADING = "Task details (each one is checked, and reported at the end):";

export type TaskKind = "fix" | "web" | "app" | "build";

// English, plus the Tagalog and Cebuano people write in (often mixed, Taglish):
// "ayusin mo yung login", "gawa ka ng website", "himoa kog app".
const FIX_WORDS = /\b(fix|bug|bugs|broken|crash|crashes|crashing|error|errors|exception|not working|doesn'?t work|does not work|fails?|failing|wrong|issue|ayusin|ayosin|i-?ayos|sira|sirang|nasira|nasisira|hindi gumagana|di gumagana|ayaw gumana|hindi nag-?(?:lo-?load|bubukas|gagana)|may mali|ayuha|guba|dili mo-?gana)\b/i;
const WEB_WORDS = /\b(website|web ?site|web ?page|landing page|landing|homepage|home page|page|site|html|css|portfolio|blog|dashboard|pahina|websayt|sayt)\b/i;
const APP_WORDS = /\b(apk|android|ios|iphone|mobile app|phone app|flutter|react native|expo|desktop app|tauri|electron)\b/i;
const BUILD_WORDS = /\b(make|build|create|add|write|implement|code|change|update|refactor|improve|set ?up|generate|program|feature|function|component|api|script|game|app|tool|gawa|gawin|gumawa|gawan|gawaan|magawa|paggawa|igawa|lagyan|ilagay|maglagay|dagdagan|idagdag|magdagdag|palitan|baguhin|i-?update|i-?add|bumuo|buuin|himo|himoa|maghimo|buhat|buhata|ibutang)\b/i;

/** What kind of job a draft asks for, or null for one that is not a task. */
export function taskKind(text: string): TaskKind | null {
  if (FIX_WORDS.test(text)) return "fix";
  if (APP_WORDS.test(text)) return "app";
  if (WEB_WORDS.test(text) && BUILD_WORDS.test(text)) return "web";
  if (BUILD_WORDS.test(text)) return "build";
  return null;
}

/** True when a draft already carries the task details. */
export function isTaskImproved(text: string): boolean {
  return text.includes(TASK_DETAILS_HEADING);
}

const DETAILS: Record<TaskKind, string[]> = {
  web: [
    "- Build it in this project, starting from what is already there; do not start over.",
    "- The page opens with no errors and shows real content (the app opens it in a browser to check).",
    "- It fits a phone screen (375px wide) and a desktop screen, with nothing cut off or overlapping.",
    "- Only real text and working links: no lorem ipsum, no dead buttons, no made-up facts about the product.",
    "- The project builds when you finish (the automatic project check passes).",
  ],
  fix: [
    "- First find the cause in the code, and name the file and line it is on.",
    "- Fix the cause, not the symptom: never hide the error, catch it silently, or skip it.",
    "- Change only what the fix needs; leave the rest of the code as it is.",
    "- The project builds after the fix (the automatic project check passes).",
    "- If the project has tests, run them; they pass, and none are weakened, skipped or deleted.",
  ],
  app: [
    "- Build it in this project, starting from what is already there; do not start over.",
    "- The project builds when you finish (the automatic project check passes).",
    "- Every screen you add or change has real content and working buttons: no placeholders.",
    "- If the project has tests, run them; they pass, and none are weakened, skipped or deleted.",
  ],
  build: [
    "- Work in this project, following the code style and patterns already in it.",
    "- Change only what the request needs; leave the rest of the code as it is.",
    "- The project builds when you finish (the automatic project check passes).",
    "- If the project has tests, run them; they pass, and none are weakened, skipped or deleted.",
  ],
};

const CLOSING = "- At the end, list each detail above as passed or failed, and say how you checked it.";

/**
 * The user's prompt, then the checkable details for its kind of job. `extra`
 * lines (a website style from Improve's picker) go in before the closing one.
 */
export function improveTaskPrompt(prompt: string, kind: TaskKind | null = taskKind(prompt), extra: string[] = []): string {
  const original = prompt.trim();
  const lines = [...DETAILS[kind ?? "build"], ...extra, CLOSING];
  return `${original}\n\n${TASK_DETAILS_HEADING}\n${lines.join("\n")}`;
}
