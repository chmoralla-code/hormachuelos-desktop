---
name: roblox-performance
description: Use when a Roblox game lags, stutters, runs out of memory or floods the network - measuring with the MicroProfiler, streaming, instance counts, loops, leaks, remote traffic and Parallel Luau.
---

# Roblox performance

Measure first, then change one thing, then measure again. Phones are the floor: a game that is smooth on a desktop and slow on a phone is slow.

## Measure

- MicroProfiler: Ctrl+F6 in Studio or on the desktop client. A frame must fit the budget: 16.67 ms for 60 FPS, 33.33 ms for 30. On a phone, turn it on in the Settings menu and open the device's address on port 1338 from a browser.
- Server: Developer Console (Ctrl+F9), MicroProfiler, Server tab (up to 60 frames, with a delay of a few seconds).
- Label your own code with `debug.profilebegin("name")` and `debug.profileend()`.
- Docs example, not a rule: one team found it had to stay under 1,000 draw calls and 1,000,000 triangles on its baseline device. Find your own numbers on a real low-end phone.
- Server memory: the docs give a budget of `6.25 GiB + 100 MiB x the largest number of connected players`; keep use under half of it.

## Streaming

`Workspace.StreamingEnabled` is on by default in new places and is set in Studio, not by script. The docs' defaults are `StreamingMinRadius` 64 and `StreamingTargetRadius` 1024 studs; keep them. Recommended: `StreamingIntegrityMode` = `PauseOutsideLoadedArea`, `StreamOutBehavior` = `Opportunistic`, `ModelStreamingBehavior` = `Improved`. A model's `ModelStreamingMode` is `Nonatomic` (default), `Atomic`, `Persistent` or `PersistentPerPlayer`; make important models (the spawn area, a boss arena) `Persistent` or `Atomic`. With streaming on, scripts must not assume a part exists on the client: `WaitForChild`, and handle it being streamed out.

## Things that cost frames

- Per-frame work: no `FindFirstChild` or `GetChildren` in a `Heartbeat` loop; cache references. Run loops only while they are needed. Spread work across frames.
- `Touched` on many parts, with no debounce, is a classic cost. Use `CanTouch = false` on parts that do not need it, and `CanCollide` and `CanQuery` off on decoration.
- Parts: anchor everything that does not move; turn `CastShadow` off on tiny parts; prefer MeshParts to unions; keep the part count down by merging what players cannot tell apart.
- Highlights: Studio limits a client to 255 at once, and a disabled one still counts.
- Particles: short `Lifetime`, modest `Rate`, a few `Emit` bursts instead of a constant stream; no emitter that runs when nobody can see it.
- Transparency and lights: many overlapping transparent parts and many shadow-casting lights are expensive on phones.

## Memory leaks

- A connection made per player or per object and never disconnected. Store it and `:Disconnect()` on removal.
- Tables keyed by `Player` that are never cleaned in `PlayerRemoving`.
- Holding references to destroyed Instances. `Destroy()` things you made and drop your references.
- Use `Debris:AddItem(instance, seconds)` for short-lived effects.

## Network

- Every RemoteEvent is throttled: about 500 requests per second per client, shared by all remote events of the same type. Do not fire per frame.
- Send changes, not whole tables. A table is copied; functions arrive as nil, metatables are lost, non-string keys become strings, and instances not replicated to the receiver arrive as nil.
- Use `UnreliableRemoteEvent` for ephemeral, continuously changing data (a position stream, a cosmetic effect). It may drop or reorder events and drops a payload over 1000 bytes. Never for purchases, damage or anything that must arrive.
- If no handler is connected yet, a RemoteEvent queues events up to a limit, then discards them and logs an error: connect handlers early.

## Parallel Luau (only for heavy, pure computation)

Put the script under an `Actor` (each Actor has its own Luau VM, so module state is not shared between Actors). Call `task.desynchronize()` to run in the parallel phase and `task.synchronize()` to go back before touching the DataModel; or use `Signal:ConnectParallel(callback)`. Most DataModel properties are not safe to write in parallel (the docs give each member a thread-safety level: Unsafe, Read Parallel, Local Safe, Safe). Share data with a `SharedTable` (string or non-negative integer keys; `cloneAndFreeze` makes a read-only copy). Use several Actors for several jobs; scripts in one Actor run one after another. Good fits: batches of raycasts, pathfinding maths, procedural generation.

## Order of attack

1. Reproduce on a phone or the emulator. 2. Open the MicroProfiler and find the tall bar. 3. Fix that one thing. 4. Re-measure. Report the before and after numbers you saw, not a guess.
