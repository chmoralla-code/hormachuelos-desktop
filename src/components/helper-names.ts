/**
 * A helper's own name: what it was sent to do, in two or three short words
 * ("Home Builder", "Auth Tester", "Memory Leak Hunter"), and the sticker that
 * fits the work. It is read off the one-line description the agent gave the
 * helper, so a chat opened again names its helpers the same way and nothing
 * has to be saved.
 *
 * The verb picks the role (build is a Builder, check a Checker, search a
 * Scout), and the object picks the word in front of it. A brief with no verb
 * we know still gets a name ("Pricing Table Helper"), and an empty one is
 * just "Helper".
 */

export interface HelperLook {
  /** "Home Builder". Never empty, never longer than NAME_LIMIT. */
  name: string;
  /** A cell of the sticker sheet (stickers.ts). */
  sticker: string;
}

interface Role {
  noun: string;
  sticker: string;
}

const role = (noun: string, sticker: string): Role => ({ noun, sticker });

const HELPER = role("Helper", "robot");
const BUILDER = role("Builder", "hammer");
const WRITER = role("Writer", "quill");
const EDITOR = role("Editor", "pencil");
const TUNER = role("Tuner", "chip");
const REFINER = role("Refiner", "sparkles");
const OPTIMIZER = role("Optimizer", "zap");
const UPDATER = role("Updater", "upload");
const FIXER = role("Fixer", "wrench");
const CHECKER = role("Checker", "clipboard");
const TESTER = role("Tester", "flask");
const REVIEWER = role("Reviewer", "glasses");
const AUDITOR = role("Auditor", "clipboard");
const HUNTER = role("Hunter", "bug");
const SCOUT = role("Scout", "binoculars");
const RESEARCHER = role("Researcher", "book");
const READER = role("Reader", "eye");
const ANALYST = role("Analyst", "chart");
const DESIGNER = role("Designer", "palette");
const STYLIST = role("Stylist", "palette");
const ANIMATOR = role("Animator", "play");
const SHIPPER = role("Shipper", "rocket");
const INSTALLER = role("Installer", "package");
const CONNECTOR = role("Connector", "link");
const RUNNER = role("Runner", "terminal");
const CLEANER = role("Cleaner", "broom");
const MOVER = role("Mover", "move");
const TRANSLATOR = role("Translator", "languages");
const EXPLAINER = role("Explainer", "chat");
const PLANNER = role("Planner", "map");
const FETCHER = role("Fetcher", "download");

/** Every sticker a helper can wear; the test checks each is on the sheet. */
export const HELPER_STICKERS: string[] = [
  ...new Set(
    [
      HELPER, BUILDER, WRITER, EDITOR, TUNER, REFINER, OPTIMIZER, UPDATER, FIXER, CHECKER, TESTER, REVIEWER, AUDITOR,
      HUNTER, SCOUT,
      RESEARCHER, READER, ANALYST, DESIGNER, STYLIST, ANIMATOR, SHIPPER, INSTALLER, CONNECTOR, RUNNER, CLEANER,
      MOVER, TRANSLATOR, EXPLAINER, PLANNER, FETCHER
    ].map((entry) => entry.sticker)
  )
];

const VERBS = new Map<string, Role>();
const verbs = (entry: Role, words: string): void => {
  for (const word of words.split(" ")) VERBS.set(word, entry);
};
verbs(BUILDER, "build create make add generate implement develop construct scaffold produce assemble gumawa gawin");
verbs(WRITER, "write draft compose document isulat");
verbs(EDITOR, "edit change modify adjust revise rewrite rename replace convert migrate port apply");
verbs(UPDATER, "update upgrade bump refresh renew modernize");
verbs(TUNER, "tweak configure setup init initialize initialise enable set");
verbs(REFINER, "refactor tidy simplify polish improve refine restructure reorganize reorganise organize organise enhance");
verbs(OPTIMIZER, "optimize optimise speed minify compress shrink");
verbs(FIXER, "fix debug repair resolve solve correct troubleshoot patch ayusin");
verbs(CHECKER, "check verify validate confirm lint ensure suriin tingnan");
verbs(TESTER, "test exercise");
verbs(REVIEWER, "review proofread critique");
verbs(AUDITOR, "audit inspect assess evaluate grade score");
verbs(HUNTER, "hunt");
verbs(SCOUT, "find search look locate discover explore trace gather collect survey map list scout identify scan hanapin");
verbs(RESEARCHER, "research investigate compare study learn");
verbs(READER, "read skim summarize summarise digest understand");
verbs(ANALYST, "analyze analyse profile measure benchmark count calculate estimate tally");
verbs(DESIGNER, "design sketch mock wireframe");
verbs(STYLIST, "style restyle theme color colour beautify decorate brand");
verbs(ANIMATOR, "animate");
verbs(SHIPPER, "deploy ship release publish launch push host export upload bundle package");
verbs(INSTALLER, "install");
verbs(CONNECTOR, "connect wire integrate hook link attach register embed plug");
verbs(RUNNER, "run execute start serve compile restart boot");
verbs(CLEANER, "delete remove drop clear prune purge strip clean wipe uninstall");
verbs(MOVER, "move copy sync import extract merge split combine join relocate");
verbs(TRANSLATOR, "translate localize localise");
verbs(EXPLAINER, "explain answer tell show teach help clarify report return give");
verbs(PLANNER, "plan outline brainstorm propose suggest ideate think decide prioritize");
verbs(FETCHER, "fetch download get pull grab load scrape crawl retrieve");

/** Words in front of the verb that are not it. */
const LEAD = new Set(["please", "now", "then", "also", "first", "next", "finally", "kindly", "just"]);

/** Dropped without a trace. */
const STOP = new Set(
  "a an the this these those all any some each every new my our your its their one and or also just only it up out how what why where ang mga na ay ito".split(" ")
);

/**
 * Where one clause of the brief ends and the next begins: a preposition, or a
 * verb of being ("why the build is slow" is the build, not the slow).
 */
const PREPS = new Set(
  "for with using in on to from into onto via that which by at as of within across under over between per so then while when if because after before until inside through without against among near is are was were be been being has have had does do did should can could will would may might must not ng sa para".split(" ")
);

/** Nouns that say what kind of thing, not which: "home page" is "home". */
const GENERIC = new Set(
  "page pages file files folder folders directory directories section sections component components module modules function functions class classes code codebase feature features task tasks work works part parts piece pieces thing things stuff project projects repo repository site website app flow logic layer step steps item items usage usages occurrences references instances change changes update updates edit edits diff diffs".split(" ")
);

/** Describing words: they never name a helper while a noun is there to. */
const ADJECTIVES = new Set(
  "unused old new dead stale extra broken failing failed duplicate duplicated unnecessary redundant temporary legacy outdated deprecated existing remaining whole entire main current latest recent other same different slow fast small big large simple basic responsive modern clean beautiful nice good better best".split(" ")
);

const TEST_WORDS = new Set(["test", "tests", "testing", "spec", "specs"]);
const TEST_MODIFIERS = new Set(["unit", "integration", "e2e", "smoke", "coverage"]);
const DOC_WORDS = new Set(["doc", "docs", "documentation", "readme", "changelog", "jsdoc", "docstring", "docstrings"]);
const HUNT_ALWAYS = new Set(["bug", "bugs", "leak", "leaks", "crash", "crashes", "regression", "regressions", "vulnerability", "vulnerabilities", "typo", "typos", "flaw", "flaws"]);
const HUNT_PLURAL = new Set(["errors", "issues", "warnings", "failures"]);
const BUG_WORDS = new Set([...HUNT_ALWAYS, ...HUNT_PLURAL, "error", "issue", "warning", "failure"]);

const ACRONYMS = new Set(
  "api css html ui ux db sql seo cli ci cd url urls json yaml xml http https sdk id ml ai pdf csv ssl tls jwt js ts jsx tsx php aws gcp qa faq cta ssr ssg orm mcp llm gpu cpu ram os ide readme pr".split(" ")
);

/** The longest name shown, in characters. */
const NAME_LIMIT = 26;
/** Two object words are kept only while they are no longer than this together. */
const PAIR_LIMIT = 14;

const FILE_LIKE = /^[\w.\-/\\]*[\w-]\.[a-z0-9]{1,5}$/i;
const VERSION_LIKE = /^v?\d+(\.\d+)+$/i;

function trimToken(token: string): string {
  return token.replace(/^[("'`[{*]+|[)"'`\]}.,;:!?*]+$/g, "");
}

function isFile(token: string): boolean {
  if (VERSION_LIKE.test(token)) return false;
  return FILE_LIKE.test(token) || token.includes("/") || token.includes("\\");
}

/** "src/utils/date.ts" is "date"; "my-page.html" is "my page". */
function fileStem(token: string): string {
  const parts = token.split(/[\\/]/).filter(Boolean);
  const last = parts[parts.length - 1] ?? token;
  const dot = last.lastIndexOf(".");
  const stem = dot > 0 ? last.slice(0, dot) : last;
  return stem.replace(/[-_]+/g, " ").trim();
}

function roleOf(first: string): Role | undefined {
  const word = first.toLowerCase();
  const tries = [word];
  if (word.length > 4 && word.endsWith("ing")) {
    const base = word.slice(0, -3);
    tries.push(base, `${base}e`);
    if (/(.)\1$/.test(base)) tries.push(base.slice(0, -1));
  } else if (word.length > 3 && word.endsWith("s")) {
    tries.push(word.slice(0, -1));
  }
  for (const attempt of tries) {
    const found = VERBS.get(attempt);
    if (found) return found;
  }
  return undefined;
}

function singular(word: string): string {
  const text = word.toLowerCase();
  if (text.endsWith("ies") && text.length > 4) return `${text.slice(0, -3)}y`;
  if (/(ch|sh|x|z|ss)es$/.test(text)) return text.slice(0, -2);
  if (text.endsWith("s") && !text.endsWith("ss") && text.length > 3) return text.slice(0, -1);
  return text;
}

function titled(word: string): string {
  const lower = word.toLowerCase();
  if (ACRONYMS.has(lower)) return lower.toUpperCase();
  // TODO stays TODO, but a long word in capitals is just shouting.
  if (word === word.toUpperCase()) {
    return word.length <= 5 && /[A-Z]/.test(word) ? word : lower.charAt(0).toUpperCase() + lower.slice(1);
  }
  // OAuth and getUser keep their own capitals.
  if (/[A-Z]/.test(word.slice(1)) && word.length <= 24) return word;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

const isGeneric = (word: string, extra?: Set<string>): boolean =>
  GENERIC.has(word.toLowerCase()) || (extra?.has(word.toLowerCase()) ?? false);

/** The last one or two words, two only while they stay short. */
function pick(words: string[]): string[] {
  const pair = words.slice(-2);
  if (pair.length === 2 && pair.join(" ").length <= PAIR_LIMIT) return pair;
  return words.slice(-1);
}

/**
 * The words that name the thing in one clause: the word in front of a kind of
 * thing is the subject ("about page" is "about", "cart drawer component" is
 * "cart drawer"); with no such noun, the last words are.
 */
function objectOf(clause: string[], extra?: Set<string>): string[] {
  const named = (words: string[]): string[] =>
    words.filter((word) => !isGeneric(word, extra) && !ADJECTIVES.has(word.toLowerCase()));
  const head = clause.findIndex((word, index) => index > 0 && isGeneric(word, extra));
  if (head > 0) {
    const before = named(clause.slice(0, head));
    if (before.length > 0) return pick(before);
  }
  const all = named(clause);
  return all.length > 0 ? pick(all) : [];
}

function compose(subject: string[], noun: string): string {
  const words = subject.map(titled);
  let name = [...words, noun].join(" ");
  if (name.length > NAME_LIMIT && words.length > 1) {
    words.splice(0, words.length - 1);
    name = [...words, noun].join(" ");
  }
  if (name.length > NAME_LIMIT && words.length === 1) {
    const room = Math.max(4, NAME_LIMIT - noun.length - 2);
    const word = words[0] ?? "";
    if (word.length > room) name = `${word.slice(0, room)}… ${noun}`;
  }
  return name;
}

export function helperLook(description: string): HelperLook {
  const tokens = description
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map(trimToken)
    .filter(Boolean);
  while (tokens.length > 1 && LEAD.has((tokens[0] ?? "").toLowerCase())) tokens.shift();
  if (tokens.length === 0) return { name: HELPER.noun, sticker: HELPER.sticker };

  let found = roleOf(tokens[0] ?? "");
  const rest = found ? tokens.slice(1) : tokens;

  // The brief in clauses: a preposition ends one and starts the next. The
  // object of the verb leads the first; "for the auth module" is the second.
  const clauses: string[][] = [[]];
  const files: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? "";
    const lower = token.toLowerCase();
    const next = (rest[index + 1] ?? "").toLowerCase();
    // "and" ends the object only when a new verb follows: "update X and fix Y".
    if (PREPS.has(lower) || ((lower === "and" || lower === "or") && roleOf(next))) {
      clauses.push([]);
    } else if (STOP.has(lower)) {
      continue;
    } else if (lower === "pull" && next.startsWith("request")) {
      clauses[clauses.length - 1]?.push("PR");
      index += 1;
    } else if (isFile(token)) {
      files.push(fileStem(token));
    } else if (/[\p{L}\p{N}]/u.test(token)) {
      clauses[clauses.length - 1]?.push(token);
    }
  }
  const words = clauses.flat();
  const hasAny = (set: Set<string>): boolean => words.some((word) => set.has(word.toLowerCase()));
  const dropWords = (drop: Set<string>): void => {
    for (let index = 0; index < clauses.length; index += 1) {
      clauses[index] = (clauses[index] ?? []).filter((word) => !drop.has(word.toLowerCase()));
    }
  };

  // Writing tests is testing; writing docs is writing; hunting a bug is a hunt.
  if (found && [BUILDER, WRITER, EDITOR, CHECKER, TESTER].includes(found) && hasAny(TEST_WORDS)) {
    found = TESTER;
    dropWords(new Set([...TEST_WORDS, ...TEST_MODIFIERS]));
  } else if (found && [BUILDER, WRITER, EDITOR].includes(found) && hasAny(DOC_WORDS)) {
    found = WRITER;
  }

  if (found && [CHECKER, AUDITOR, SCOUT, RESEARCHER, REVIEWER, TESTER, HUNTER].includes(found)) {
    for (let at = 0; at < clauses.length; at += 1) {
      const clause = clauses[at] ?? [];
      const index = clause.findIndex((word) => HUNT_ALWAYS.has(word.toLowerCase()) || HUNT_PLURAL.has(word.toLowerCase()));
      if (index < 0) continue;
      const bug = singular(clause[index] ?? "bug");
      let modifier = clause
        .slice(0, index)
        .filter((word) => !isGeneric(word, BUG_WORDS))
        .pop();
      for (let later = at + 1; !modifier && later < clauses.length; later += 1) {
        modifier = (clauses[later] ?? []).filter((word) => !isGeneric(word, BUG_WORDS)).pop();
      }
      return { name: compose([...(modifier ? [modifier] : []), bug], HUNTER.noun), sticker: HUNTER.sticker };
    }
  }

  const extra = found === FIXER ? BUG_WORDS : undefined;
  let subject: string[] = [];
  for (let at = 0; at < clauses.length; at += 1) {
    subject = objectOf(clauses[at] ?? [], extra);
    if (subject.length === 0) continue;
    // "the docs for the CLI": the docs alone would name every docs helper alike.
    const only = subject.length === 1 ? (subject[0] ?? "") : "";
    if (found === WRITER && DOC_WORDS.has(only.toLowerCase())) {
      for (const later of clauses.slice(at + 1)) {
        const what = objectOf(later, extra);
        if (what.length > 0) {
          subject = [...what.slice(-1), only];
          break;
        }
      }
    }
    break;
  }
  if (subject.length === 0 && files[0]) subject = [files[0]];
  if (subject.length === 0) {
    const plain = clauses.find((clause) => clause.length > 0);
    if (plain) subject = plain.slice(-1);
  }

  const chosen = found ?? HELPER;
  if (subject.length === 0 && !found) return { name: HELPER.noun, sticker: HELPER.sticker };
  return { name: compose(subject, chosen.noun), sticker: chosen.sticker };
}

/** The name, or the name and a number when another helper of the reply already has it. */
export function uniqueHelperName(taken: Iterable<string>, name: string): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  for (let count = 2; ; count += 1) {
    const next = `${name} ${count}`;
    if (!used.has(next)) return next;
  }
}
