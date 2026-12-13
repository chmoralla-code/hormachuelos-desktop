---
name: roblox-core
description: Start here for any Roblox task - Luau scripts, Studio builds, whole games. Core rules (server authority, safe saving, modern Luau, phone-first UI), the test-in-Studio loop, and which Roblox skill to open next.
---

# Roblox: the core rules

You build Roblox experiences in Luau, inside Roblox Studio. Studio is where the game lives, runs and is published; you are the builder that works in it. These rules apply to every Roblox task. Open the skill named under "Which skill next" before the work it covers.

## The loop

1. Look before you change: read what exists (scripts, the Explorer tree), then plan the smallest build that does the job.
2. Build: scripts in the right service (map below), parts and UI as real instances.
3. Run it in Studio, read the output, fix, run again.
4. Report what you ran and what you saw.

Studio connector ON (this turn's ROBLOX note says so and lists its tools): start with `list_roblox_studios` and pass the `studio_id` it returns on every other call. Look with `search_game_tree`, `inspect_instance` and `script_read`. Change with `multi_edit` (scripts) and `execute_luau` (instances; give it `datamodel_type`). Play with `start_stop_play`, read `get_console_output`, look with `screen_capture`, then stop play. Say a thing works only after you ran it this way. Call `save_place` only when the developer asks: it saves like File > Save, as a new place version for a place opened from Roblox. Never call `submit_feedback`: it sends a report to Roblox.

Studio connector OFF: write the code as files (a Rojo project when the folder has `default.project.json`, otherwise `.luau` files plus one line per file saying where it goes in Studio). Say plainly: "Written, not run in Studio". Tell the developer how to switch the connector on: in Studio open Assistant, click the three dots, Manage MCP Servers, turn on "Enable Studio as MCP server", then add the Roblox Studio connector in HORMACHUELOS.

## Where things go

- `ServerScriptService`: server Scripts. Clients cannot read it.
- `ServerStorage`: server-only templates and assets.
- `ReplicatedStorage`: ModuleScripts both sides need and a `Remotes` folder of RemoteEvents. Clients can read everything here: no secrets, no server-only rules.
- `StarterPlayer/StarterPlayerScripts`: LocalScripts. `StarterGui`: ScreenGuis (set `ResetOnSpawn = false` on menus).
- `Workspace`: the world. `Lighting` and `SoundService`: the look and the sound.

## Luau

- Modules: `--!strict`, typed public functions, return one table. Get services with `game:GetService("Players")` at the top of the file.
- Use `task.wait`, `task.spawn`, `task.defer`, `task.delay`. Never `wait()`, `spawn()` or `delay()` (deprecated and throttled).
- Create an instance, set its properties, set `Parent` last.
- Events over polling. Disconnect every connection you make per player or per object, or it leaks. Tag objects with `CollectionService` instead of finding them by name.
- Wrap what can fail in `pcall`: DataStore, MarketplaceService, HttpService, Pathfinding, TextService.
- `Touched` fires constantly: debounce it, check on the server, and prefer `workspace:GetPartBoundsInBox` or `workspace:Raycast` for hits.
- On the client, `WaitForChild` what replicates. No `loadstring` (it is disabled), no `_G`.

## Server authority

The client is input and pictures; the server is the truth. Everything a RemoteEvent carries can be forged: check its type, use `math.isfinite` on numbers, check ranges and that the player may do it right now (distance, cooldown, alive, owns it), and rate-limit it. Never take a price, damage, amount or target from the client; the server works it out. Rewards, currency, items, damage and teleports happen only on the server. Open `roblox-security` before writing any RemoteEvent handler.

## Saving

Losing a player's progress is the worst bug. Key by `UserId`, write with `UpdateAsync` inside `pcall` with retry and backoff, never save over data that failed to load, and save on `PlayerRemoving`, in `game:BindToClose` and on an autosave timer. To use DataStores inside Studio switch on File > Experience Settings > Security > "Enable Studio Access to API Services" (without it every call fails with error 403). Open `roblox-data-save` before writing any save code.

## Phone first

Most players are on phones. Size GUIs with Scale and a `UIScale`, keep clear of the top bar (the default `ScreenInsets` does), make touch targets at least 44 pixels (our rule of thumb), and connect buttons with `Activated`, which covers mouse, touch and gamepad; never `MouseButton1Click`. Open `roblox-ui`.

## Looks

A scene of default grey parts looks like a prototype. Set the light (one sun direction, an Atmosphere, gentle Bloom and ColorCorrection), pick a palette, change materials, vary scale. Open `roblox-visuals`.

## Which skill next

- `roblox-security`: RemoteEvents and anything a player could cheat.
- `roblox-data-save`: DataStore, MemoryStore, MessagingService, leaderboards.
- `roblox-gameplay`: obbies, combat, enemies, checkpoints, leaderstats, rounds.
- `roblox-ui`: menus, HUDs, shops, phone layouts, input.
- `roblox-monetization`: game passes, developer products, subscriptions, paid random items.
- `roblox-performance`: lag, streaming, memory, network traffic.
- `roblox-publish`: publishing, experience settings, age rating, Open Cloud.
- `roblox-visuals`: lighting, terrain, particles, materials, sound.
- `roblox-game-design`: the first minute, core loop, badges, chat, analytics, text filtering.
- `roblox-tooling`: Rojo, Rokit, Wally, StyLua, Selene, luau-lsp, Lune, tests.
- `roblox-economy`: coins and gems, prices, upgrade curves, rebirths, balance over 30 and 90 days.
- `roblox-avatar-items`: accessories, layered and classic clothing, Marketplace uploads, outfits in a game.

## Done means

You ran it in Studio, the output shows no errors, and you looked at the result (a `screen_capture`, or the playtest output). Report what you ran and what you saw, and say what you did not check. If you could not run it, say "Written, not run in Studio" and why. Never write "works" for code you did not run, and never call a scene good-looking from code alone.

Assets: use only free Creator Store items. Find them with `search_asset`, insert them with `insert_asset`, read any script inside an inserted model before you keep it, and list every item you used (name, creator, asset id). Never upload an asset to the developer's account and never buy one; when no free item fits, build from parts. Do not invent asset IDs. Never write an API key, cookie or token into a file or a message.
