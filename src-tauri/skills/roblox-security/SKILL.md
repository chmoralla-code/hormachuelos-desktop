---
name: roblox-security
description: Use for RemoteEvents, RemoteFunctions, shops, damage, currency, teleports - anything a Roblox player could cheat. Server authority, argument checks, rate limits, safe script layout, and a review checklist.
---

# Roblox security: the server decides

An exploiter can fire any RemoteEvent or RemoteFunction they can see, at any speed, with any arguments except the first one (the `Player`). Design so a forged call can do no harm. Source: Roblox's "Security tactics" guide (create.roblox.com/docs/scripting/security/security-tactics).

## Ground rules

1. The server is the source of truth. The client sends intent ("I swung my sword"); the server decides what happens.
2. Never take a price, damage, amount, position or target from the client as a fact. The server looks the value up or works it out.
3. Server logic lives in `ServerScriptService` or `ServerStorage`. Anything in `ReplicatedStorage`, `Workspace` or `StarterGui` can be read by a client.
4. Keys, webhooks and secrets never go in a script a client can read. `HttpService` only works from the server.
5. Ask of every feature: "What happens if this runs a thousand times a second with random arguments?"

## Validate every remote in three layers

1. Context: may this player do this right now? (alive, in range, the cooldown is over, owns the item, the round is running)
2. Type and shape: check `typeof` of every argument, cap string length and table size. For an Instance argument check `typeof(x) == "Instance"`, its class with `IsA`, and where it lives with `IsDescendantOf` - a "part" can be any part in the game.
3. Value: numbers must pass `math.isfinite` (NaN slips through `n < 0 or n > 100`), be whole where whole is meant, and sit in range. IDs come from a list the server holds.

```lua
--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Players = game:GetService("Players")

local BuyItem = ReplicatedStorage:WaitForChild("Remotes"):WaitForChild("BuyItem") :: RemoteEvent
local PRICES: { [string]: number } = { Sword = 100, Shield = 80 } -- the server's truth
local lastCall: { [Player]: number } = {}

BuyItem.OnServerEvent:Connect(function(player: Player, itemId: unknown, quantity: unknown)
	if typeof(itemId) ~= "string" or typeof(quantity) ~= "number" then return end
	if not math.isfinite(quantity) or quantity < 1 or quantity > 10 or quantity % 1 ~= 0 then return end
	local price = PRICES[itemId]
	if price == nil then return end
	local now = os.clock()
	if now - (lastCall[player] or 0) < 0.25 then return end -- rate limit
	lastCall[player] = now
	-- the server reads the player's cash and takes the money; the client sent no amounts
end)

Players.PlayerRemoving:Connect(function(player: Player)
	lastCall[player] = nil
end)
```

## More rules

- Rate-limit on the server: a token bucket per player (the guide's example is 5 calls per 10 seconds; pick numbers that fit the feature). A client-side limit protects nothing.
- Be a gatekeeper, not a relay: never pass client data to `FireAllClients` unchecked.
- No remote that takes a path or an Instance and deletes, moves or edits it.
- Never `InvokeClient` on a RemoteFunction: the client can refuse to answer and stall the server thread. Use RemoteEvents in both directions.
- `ProximityPrompt.Triggered` has a server-side distance check; `ClickDetector` has none, so check the distance yourself.
- Damage and hits: the server raycasts or overlaps, checks the shooter's origin is near their character and the hit is not behind a wall, and enforces the cooldown. See `roblox-gameplay`.
- `Humanoid.WalkSpeed` replicates from the client, so it cannot be your speed limit. To catch speed or teleport hacks, compare a character's position over time on the server with slack for lag, and log or flag before you ban.
- Network ownership: a client simulates unanchored parts near its character. Give unanchored parts that matter (NPCs, pickups) to the server with `part:SetNetworkOwner(nil)`. It cannot be set on anchored parts.
- Purchases grant only inside `MarketplaceService.ProcessReceipt`, never on a client "finished" signal. See `roblox-monetization`.
- Obby progress: accept stages in order and flag a stage time faster than a human could manage.
- Device Trust signals can help, but they never replace server checks.

## Review checklist (go through it before you say done)

- [ ] Each RemoteEvent handler checks context, type and value, with `math.isfinite` on numbers.
- [ ] No client-sent price, damage, amount or target is trusted.
- [ ] Rewards, currency, items, damage and teleports are granted on the server only.
- [ ] Nothing secret sits in `ReplicatedStorage`, `Workspace` or a LocalScript.
- [ ] Cooldowns and rate limits are on the server, and per-player tables are cleared in `PlayerRemoving`.
- [ ] Unanchored parts that matter have the server as their network owner.
