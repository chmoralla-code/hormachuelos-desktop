# HORMACHUELOS CLI

The assistant, in your terminal. Same account as the desktop app, same models,
same reply layout - with a small command set made for a terminal.

```
hormachuelos
```

That is the whole manual for day one: type `/` for the eight commands, ask
anything, and the answer arrives in the app's own style - short `##` headings,
**bold** lead-ins, `---` dividers, small tables, beginner words.

## Commands

| Command | What it does |
| --- | --- |
| `/login` | Opens the approval page in your browser; approve this PC and the CLI finishes by itself |
| `/logout` | Signs out on this PC |
| `/usage` | This week's allowance, the reset day, and what this session spent |
| `/models` | The model picker - start typing to filter, enter to pick |
| `/connect` | Connect a provider with your own key - keep several keys per provider, switch between them or remove one |
| `/reasoning` | How hard the model thinks: low, medium, high, max |
| `/update` | Checks the website for the newest version |
| `/version` | CLI, Node, model, reasoning and folder |

Exit with `ctrl+c` (or `ctrl+d` on an empty input). While a reply is streaming,
`ctrl+c` stops it - the partial answer stays.

## Tools and thinking

When the desktop app's agent engine is installed on this PC, the terminal uses
it: the answer can read files, search the project, run commands and delegate
subtasks, and its thinking shows above the reply. The model list is the
account's own list, handed to the engine for the run - your own engine setup is
never modified.

Without that engine the CLI still answers - from the model's own knowledge,
with one quiet line saying `Tools off`. Nothing else changes.

## Keys

| Key | What it does |
| --- | --- |
| `enter` | Send, or run the highlighted command |
| `esc` | Close the palette or picker |
| `up` / `down` | Scroll the conversation, or move in an open list |
| `page up` / `page down` | Scroll a page |
| `home` / `end` | Top / bottom of the conversation |
| `ctrl+c` | Stop a run; press again (or when idle) to exit |
| `ctrl+a` / `ctrl+e` | Start / end of the input line |
| `ctrl+u` / `ctrl+w` | Clear the line / delete the last word |

## Install

From the project folder that holds this `cli/` directory:

```powershell
npm install -g ./cli
```

Then `hormachuelos` works from any folder. To update an installed copy after
new code lands, run the same command again (or `/update` for the exact path).

## What it needs

- **Node 20 or newer** (`node --version`).
- **A real terminal** - Windows Terminal, PowerShell, iTerm, any shell with a
  TTY. It refuses to run in a pipe, on purpose: the interface is interactive.
- **A HORMACHUELOS account** for the models: `/login` approves this PC in the
  browser, the same way the desktop app does. No password is ever typed into
  the CLI. House names run through the same gateway the app calls - the alias
  travels as itself and the gateway picks the account behind it, so no provider
  key reaches this PC. Only a non-house row fetches a provider key, at the
  moment of use, kept in memory and never written to disk.
- **Optionally, the desktop app's agent engine** - already installed wherever
  the app runs. It is what gives the terminal tools and thinking.

The allowance is the account's weekly window, shown in the bottom bar and by
`/usage`. Every reply reports its tokens back to the account, so the website's
numbers include what the terminal spent.

## Files it keeps

```
~/.hormachuelos/cli/config.json   session, model, reasoning, usage ledger
~/.hormachuelos/cli/keys.json     keys you connected with /connect, several per provider
```

Those are the only files the CLI writes on purpose, plus one setting in the
tools engine's own web-search preferences (`"workflow": "none"`), so a web
search answers in the terminal instead of opening a browser page. While a run is live it also
drops a small temporary file (in the system's temp folder) naming the account's
models for the engine, and removes it when the run ends. Every launch starts a
fresh conversation - the CLI keeps the current one in memory while it runs and
never replays an old one - and nothing you type is written to disk.

## Development

- `src/catalog.json` is generated from the app's own list so the picker can
  never drift: `npm run sync-catalog` (run it whenever
  `src/components/models.ts` changes).
- `src/engine.mjs` drives the installed agent engine over its JSON protocol:
  one process per session, tools and thinking mapped to plain transcript lines,
  every engine string through `scrubEngine`, and the account's model list handed
  over in memory by `src/engine/extension.mjs` (loaded with `--extension`).
  `HORMACHUELOS_PI_PATH` overrides engine discovery, the same override the app
  honours.
- `hormachuelos --selftest` renders sample frames to stdout - useful without a
  terminal, and it exercises the markdown renderer, the tool lines and a tool
  question.
- Reply text, prompts and the secrecy scrubber (`src/scrub.mjs`, `src/prompt.mjs`)
  are ports of the app's `src-tauri/src/secrecy.rs` and `agent.rs`, so both
  surfaces answer the same way.
