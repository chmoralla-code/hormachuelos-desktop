---
name: roblox-tooling
description: Use for Roblox projects kept as files - Rokit, Rojo, Wally, StyLua, Selene, luau-lsp, Lune, tests, and how they fit with the Studio connector and Open Cloud. What to install, what to run, what to check first.
---

# Roblox tooling: projects as files

Two ways to work. In Studio, the connector edits the open place directly. As files, a Rojo project on disk syncs into Studio and works with git. Pick one per script: never edit the same script in both, because Rojo overwrites Studio edits at the next sync. Ask which the developer wants if the folder does not say (`default.project.json` means files).

## What is installed

The app tells you each turn which of `rojo`, `wally`, `stylua`, `selene`, `luau-lsp` and `lune` are on the PATH. If one is missing, say what you cannot run, and give the developer the install line. Do not install tools without their agreement.

## Rokit (the toolchain manager)

Install (PowerShell): `Invoke-RestMethod https://raw.githubusercontent.com/rojo-rbx/rokit/main/scripts/install.ps1 | Invoke-Expression`; on macOS and Linux: `curl -sSf https://raw.githubusercontent.com/rojo-rbx/rokit/main/scripts/install.sh | bash`. Commands: `rokit init`, `rokit add <owner/tool>` (adds and installs), `rokit install` (everything the project lists), `rokit list`, `rokit update`. Project tools live in `rokit.toml`:

```toml
[tools]
luau-lsp = "JohnnyMorganz/luau-lsp@1.70.1"
lune = "lune-org/lune@0.10.5"
stylua = "JohnnyMorganz/StyLua@2.6.0"
```

(That is the shape, copied from Lune's own `rokit.toml`; versions move.) Let `rokit add rojo-rbx/rojo` write an entry and its current version instead of typing a version by hand. Rokit reads projects that already use Foreman or Aftman. Aftman's own maintainer lost interest in Roblox, so prefer Rokit for new projects.

## Rojo (files to Studio)

- `rojo init my-game` starts a project. `rojo serve` starts live sync (port 34872 by default); in Studio open the Rojo plugin and press Connect. `rojo build -o build.rbxl` makes a place file (`.rbxlx` is the XML form). `rojo sourcemap --watch default.project.json --output sourcemap.json` writes the sourcemap that luau-lsp reads.
- `default.project.json`: `name` and `tree` are required. Instance keys are `$className`, `$path`, `$properties` and `$ignoreUnknownInstances`.

```json
{
  "name": "MyGame",
  "tree": {
    "$className": "DataModel",
    "ReplicatedStorage": { "$className": "ReplicatedStorage", "$path": "src/shared" },
    "ServerScriptService": { "$className": "ServerScriptService", "$path": "src/server" },
    "StarterPlayer": {
      "$className": "StarterPlayer",
      "StarterPlayerScripts": { "$className": "StarterPlayerScripts", "$path": "src/client" }
    }
  }
}
```

- Name files by type: `Name.server.luau` is a Script, `Name.client.luau` a LocalScript, `Name.luau` a ModuleScript, `init.luau` makes the folder itself the script.
- Do not use `rojo upload`: it needs a `.ROBLOSECURITY` cookie, a full account login. Publish with Open Cloud (`roblox-publish`).

## Wally (packages)

`wally init`, `wally install`, `wally publish`; add `rokit add UpliftGames/wally`. `wally.toml` has `[package]` (`name` as `scope/name`, `version`, `realm`, `registry`), `[dependencies]` (shared), `[server-dependencies]` and `[dev-dependencies]`. A dependency looks like `Roact = "roblox/roact@1.2.0"`. Mount `Packages`, `ServerPackages` and `DevPackages` in the Rojo project. Add a package only with the developer's agreement, and pin its version.

## Format, lint, type-check

- StyLua: `stylua src/` formats; `stylua --check src/` prints a diff and exits with status 1 if anything needs formatting. Config in `stylua.toml` or `.stylua.toml`.
- Selene: `selene src/` lints. Roblox lints are built in. Put `std = "roblox"` in `selene.toml` (the usual setting in Roblox projects; selene's own configuration page does not show it, so if selene reports an unknown standard library, run `selene generate-roblox-std`).
- luau-lsp: the command line is `luau-lsp analyze`. Its flags include `--platform roblox`, `--sourcemap sourcemap.json` (only with the roblox platform), `--definitions @roblox=<definitions file>` (repeatable), `--base-luaurc <file>`, `--ignore <glob>` and `--formatter default|plain|gnu`. These were read from luau-lsp's source, not a doc page: run `luau-lsp analyze --help` on the installed version before relying on them.
- Lune: `lune run <script>` runs a Luau script outside Roblox (build steps, file tasks); `lune list` lists scripts. The changelog mentions `lune setup` for type definitions, but the current usage page does not; if it is missing, skip it.
- Add `--!strict` to new modules, and fix what the analyzer reports rather than silencing it.

## Tests

The docs give no test framework as the recommended one. TestEZ is archived (read-only since 14 Sep 2024). Jest for Roblox (`jsdotlua/jest-lua`, installed through Wally, for example `JestGlobals = "jsdotlua/jest-globals@3.10.0"`) can currently only run inside Roblox. For quick checks without a framework, put assertions in a ModuleScript and run it with the connector's `execute_luau` (or in a play test), then read `get_console_output`. A test you did not run is not a result: say so.

## With the Studio connector

Use the file tools for source code (so git and Rojo stay the truth) and the connector to play, read the console, take screenshots and inspect instances (`roblox-core`). If a script exists in both places, tell the developer which wins.

## Open Cloud

Publishing a built place is in `roblox-publish`. The Luau Execution Open Cloud API was not found in the docs on 11 Nov 2026; do not build on it before reading its guide. API keys stay in environment variables or CI secrets, never in files.
