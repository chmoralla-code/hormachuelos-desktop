# HORMACHUELOS

ChatGPT-style AI agent studio for Windows. Natural language in - websites, apps, and scripts out.

![HORMACHUELOS builds a snake game from one message: every step shown as it works, then opened in the preview and played](readme/demo.gif)

HORMACHUELOS is a fresh, cloud-first desktop studio built with Tauri 2 + Rust. It pairs a ChatGPT-style chat experience (bubbles, streaming markdown, collapsible "Thoughts") with Codex-style agent execution (tool cards, terminal output, file-change ledger, checkpoint restore).

## Highlights

- **ChatGPT-style conversation**: centered chat column, user bubbles, streaming assistant markdown, and an ordered reply stream where thinking, text, tool calls, and subagents appear in the order they happened.
- **Projectless chat**: start a persisted conversation without a project folder; file, shell, Git, and preview tools stay disabled until a project is opened.
- **Model picker**: switch providers and models from the chat header or Settings, including OpenRouter's `openrouter/free` automatic free-model router.
- **Codex-style tool cards**: every `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep`, `run_command`, and `git_*` call appears as an expandable card with status, summary, arguments, and the tool's result.
- **Agentic loop**: think -> tool_call -> observe, up to a configurable number of iterations, with Stop support that restores the pre-run checkpoint.
- **Subagents**: the `task` tool delegates a self-contained subtask to a nested agent that shares the project and tool set, rendered as an indented block with its own tool calls, tools used, and call count.
- **Thinking stream**: provider reasoning (DeepSeek-style `reasoning` deltas, or inline `<think>...</think>` spans) renders as collapsible thinking blocks instead of leaking into the answer.
- **Approvals**: picked in the composer mode menu. `Ask first` asks before commands, deletions, web and browser use, and anything outside the project; `Approve for me` (the default for new installs) asks only before risky steps - deleting whole folders, installs on the computer, Git history rewrites, system settings, and changes outside the project; `Full access` never asks. Each approval card offers Allow once, Always allow in this chat, or Deny.
- **Pi integration**: HORMACHUELOS drives the [Pi](https://pi.dev) coding agent (`pi_run`), installs packages from the 5388-package pi.dev catalog (`pi_install`), and reports the installed set (`pi_list`), with a Pi panel in the inspector.
- **File and shell tools**: `read_file` (with paging), `write_file`, `edit_file`, `list_dir`, `glob`, `grep`, `make_dir`, `delete_path`, `move_path`, `copy_path`, `run_command`, `git_*`, `task`, `pi_*`, and `done`.
- **Hidden PowerShell runner**: shell commands run without any visible console window; stdout/stderr stream into the Console tab.
- **Providers**: OpenAI, DeepSeek, OpenRouter, GLM, and Command Code (all OpenAI-compatible, streaming) plus Anthropic and Gemini adapters. API keys live only in the Windows Credential Manager.
- **Project system**: a project tree in the sidebar - each project with its own chats and a + for a new chat there, pins, names of your own, and missing folders marked with Locate folder. Chats keep running in the background when you open another project (each run stays in its own project folder), and a folder can be renamed on disk with its chats following. New projects start in Documents\Hormachuelos; names Windows refuses are caught as you type. The AI is told which project it is in and keeps its work there.
- **Inspector**: Files (sandboxed tree + preview), Changes (run change ledger), Console (live output), Preview (sandboxed iframe of the generated `index.html`).
- **Checkpoints**: files touched by the agent are snapshotted before mutation; one command restores them.

## Download

Ready to use, no build needed - get it from [hormachuelos.com](https://hormachuelos.com):

- **Windows 10/11:** [HORMACHUELOS-Setup.exe](https://hormachuelos.com/downloads/HORMACHUELOS-Setup.exe)
- **macOS:** [hormachuelos.com/mac](https://hormachuelos.com/mac)
- **Linux:** [hormachuelos.com/linux](https://hormachuelos.com/linux)
- **Android phone remote:** [HORMACHUELOS-Remote.apk](https://hormachuelos.com/downloads/android/HORMACHUELOS-Remote.apk)

## Build

```bash
npm install
npm run tauri build   # produces exe + MSI + NSIS installers
```

GitHub Actions does this automatically: every push runs `cargo check/test` plus the frontend typecheck/build; a `v*` tag builds all three installers and attaches them to the GitHub Release.

## Architecture

```
src-tauri/src/
  lib.rs        Tauri commands + state registration
  agent.rs      Agentic loop orchestrator (think -> tool_call -> observe) + `task` subagent delegation
  tools.rs      Tool schemas, permission-aware path sandbox, hidden shell runner
  pi.rs         Pi (pi.dev) CLI bridge: status, package install/remove, prompt runs
  workspace.rs  Project-root-contained file tree + read-only preview
  threads.rs    Per-project thread persistence
  checkpoint.rs Run file snapshots + restore
  config.rs     Settings + OS keychain API keys
  llm/          OpenAI-compatible (streaming) + Anthropic + Gemini providers
                think_tags.rs splits inline <think> spans into the thinking channel
src/
  main.ts       Bootstrap, event routing, thread/project wiring
  ipc.ts        Typed invoke wrappers + agent event types
  components/   chat, sidebar, workspace, settings, icons, markdown
  theme/        ChatGPT-style light/dark design tokens
```
