// Entry point: the flags, the self-test frame, and the interactive CLI.
//
//   hormachuelos              open the assistant
//   hormachuelos --version    print the CLI version
//   hormachuelos --help       the short manual
//   hormachuelos --selftest   render sample frames without a terminal

import { COMMANDS, runCli } from "./app.mjs";
import { CLI_VERSION, CONFIG_PATH, PACKAGE_DIR } from "./config.mjs";

const HELP = `HORMACHUELOS - the assistant, in your terminal.

Usage
  hormachuelos              Ask anything. Type / for the command list.
  hormachuelos --version    Print this copy's version.
  hormachuelos --help       This text.
  hormachuelos --selftest   Render sample screens and exit.

Commands
  /login      Sign in to your HORMACHUELOS account (browser approval)
  /logout     Sign out on this PC
  /usage      See this week's token allowance
  /models     Pick a model - typing filters the list
  /connect    Connect a provider with your own key
  /reasoning  Set how hard the model thinks
  /update     Check for a newer version
  /version    Show CLI, Node and system details

Keys
  enter       Send the message, or run the highlighted command
  esc         Close the command palette or picker
  up / down   Scroll the conversation (or the open list)
  ctrl+c      Stop a running reply; press again to exit
  ctrl+d      Leave when the input is empty

Files
  ${CONFIG_PATH}
  ${PACKAGE_DIR}`;

function demoState(overrides = {}) {
  return {
    brand: "HORMACHUELOS",
    version: CLI_VERSION,
    folder: "H-O-R-M-A-C-H-U-E-L-O-S",
    cwd: "C:\\Users\\you\\Projects\\H-O-R-M-A-C-H-U-E-L-O-S",
    email: "admin@hormachuelos.app",
    entries: [],
    draft: "",
    caret: 0,
    overlay: null,
    scroll: 0,
    busy: false,
    busyPhase: "thinking",
    busyNote: "",
    spinnerStep: 3,
    signedIn: true,
    usageLabel: "4.8M left",
    usageCommand: "/usage",
    modelLabel: "DeepSeek V4.1 Flash",
    modelContext: "160K",
    effort: "medium",
    effortLabel: "medium",
    ...overrides
  };
}

function selftest(renderFrame) {
  const frames = [
    {
      name: "empty session, signed in",
      rows: renderFrame(demoState(), 100, 30)
    },
    {
      name: "signing in",
      rows: renderFrame(
        demoState({
          signedIn: false,
          usageLabel: "signed out",
          usageCommand: "/login",
          busy: true,
          loginActive: true,
          busyPhase: "signing in",
          entries: [
            {
              kind: "card",
              content:
                "## Sign in\n- **Code**: `YHJ9-AHHV`\n- Approve this PC in the browser: hormachuelos.com/authorize.html?code=YHJ9-AHHV",
              version: 0
            }
          ]
        }),
        100,
        30
      )
    },
    {
      name: "a reply, a card, a notice",
      rows: renderFrame(
        demoState({
          entries: [
            { kind: "user", content: "How do I read a JSON file in Node? Give me a short example.", version: 0 },
            {
              kind: "assistant",
              version: 0,
              content: [
                "Read it with `fs.readFileSync` and parse it with `JSON.parse`. Two lines does it.",
                "",
                "## Example",
                "",
                "```js",
                "import { readFileSync } from \"node:fs\";",
                "const config = JSON.parse(readFileSync(\"config.json\", \"utf8\"));",
                "```",
                "",
                "---",
                "",
                "- **`readFileSync`** returns the raw text",
                "- **`JSON.parse`** turns that text into a real object",
                "- Wrap it in `try` / `catch` when the file may be missing",
                "",
                "| Function | What it gives you |",
                "| --- | --- |",
                "| `readFileSync` | the file as text |",
                "| `JSON.parse` | a JavaScript object |",
                "",
                "Say the word and I will show the `async` version."
              ].join("\n")
            },
            {
              kind: "card",
              content:
                "## Usage\n- **Plan**: Pro\n- **Left**: 4.8M of 6M this week\n- **Resets**: Fri, Sep 19, 6:00 PM",
              version: 0
            },
            { kind: "notice", content: "3.1K tokens", tone: "plain" }
          ]
        }),
        100,
        34
      )
    },
    {
      name: "tools at work",
      rows: renderFrame(
        demoState({
          busy: true,
          busyPhase: "writing",
          busyNote: "✎ Editing package.json",
          entries: [
            { kind: "user", content: "Find the current Node LTS version and set it in package.json.", version: 0 },
            {
              kind: "assistant",
              version: 0,
              streaming: false,
              content: "I will look it up first, then edit the file."
            },
            { kind: "tool", label: "⌖ Found files package.json", status: "done", version: 0 },
            { kind: "tool", label: "⊕ Searched the web Node LTS version", status: "done", version: 0 },
            { kind: "tool", label: "✎ Editing package.json", status: "running", version: 0 },
            {
              kind: "assistant",
              version: 0,
              streaming: true,
              reasoning: "The page lists 24 as the current LTS.",
              content: "Node 24 is the current LTS, so that is the version in `engines`."
            }
          ]
        }),
        100,
        30
      )
    },
    {
      name: "a tool asks a question",
      rows: renderFrame(
        demoState({
          busy: true,
          busyNote: "Which database should the project use?",
          entries: [
            { kind: "user", content: "Set up the database for the project.", version: 0 },
            { kind: "tool", label: "◇ Delegated a subtask", status: "done", version: 0 },
            {
              kind: "card",
              content:
                "## Which database should the project use?\n\nBoth are already installed on this PC, so either one works.",
              version: 0
            }
          ],
          overlay: {
            kind: "ask",
            items: [
              { label: "SQLite (a single file, nothing to install)" },
              { label: "PostgreSQL (a server you can share)" }
            ],
            all: [],
            index: 0
          }
        }),
        100,
        30
      )
    },
    {
      name: "the command palette",
      rows: renderFrame(
        demoState({
          draft: "/",
          caret: 1,
          overlay: {
            kind: "palette",
            items: COMMANDS.map((command) => ({
              label: command.label,
              description: command.description,
              id: command.id
            })),
            index: 2
          }
        }),
        100,
        30
      )
    },
    {
      name: "the model picker",
      rows: renderFrame(
        demoState({
          overlay: {
            kind: "models",
            items: [
              { label: "DeepSeek V4.1 Flash", right: "160K", current: true },
              { label: "Muse Spark 1.3 Contributor (Free)", right: "1M" },
              { label: "Tencent Hy4 Preview", right: "1M" },
              { label: "GLM-5 Air", right: "200K" }
            ],
            index: 1
          }
        }),
        100,
        30
      )
    }
  ];

  for (const frame of frames) {
    process.stdout.write(`\n--- ${frame.name} ---\n`);
    process.stdout.write(frame.rows.join("\n"));
    process.stdout.write("\n");
  }
}

export async function main(argv) {
  // Options end at "--"; anything that is not an option is a question typed on
  // the command line, which the full-screen window does not take.
  const end = argv.indexOf("--");
  const options = end === -1 ? argv : argv.slice(0, end);
  const words = [...options.filter((arg) => !arg.startsWith("-")), ...(end === -1 ? [] : argv.slice(end + 1))];
  if (words.length) {
    console.error("Start 'hormachuelos' on its own, then type your question inside.");
    return 1;
  }
  if (options.includes("--help") || options.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  if (options.includes("--version") || options.includes("-v")) {
    console.log(`HORMACHUELOS CLI v${CLI_VERSION}`);
    return 0;
  }
  if (options.includes("--selftest")) {
    const { renderFrame } = await import("./view.mjs");
    selftest(renderFrame);
    return 0;
  }
  const known = new Set(["--help", "-h", "--version", "-v", "--selftest"]);
  const unknown = options.find((arg) => arg.startsWith("-") && !known.has(arg));
  if (unknown) {
    console.error(`Unknown option: ${unknown}`);
    console.error("Run 'hormachuelos --help' for the options.");
    return 1;
  }
  return runCli();
}
