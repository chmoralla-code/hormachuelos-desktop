---
name: roblox-data-save
description: Use for saving player data in Roblox - DataStore, session locking, retries, autosave, BindToClose - plus MemoryStoreService, MessagingService, leaderboards and their documented limits.
---

# Roblox data saving

Losing a player's progress is the worst bug a game can have. Build saving first, test it by leaving and rejoining, and only then build features that depend on it.

## Rules

1. Key by `UserId` (`Player_<UserId>`), never by name; names change.
2. Write with `UpdateAsync`, not `SetAsync`, whenever the new value depends on the old one. `UpdateAsync` reads first, counts against both the read and the write budget, its callback cannot yield, and returning `nil` cancels the write. `SetAsync` is quicker, but two servers can overwrite each other.
3. Wrap every DataStore call in `pcall` and retry transient failures with exponential backoff and a little jitter, with a cap on attempts. Do not retry invalid requests. A failed write may still have succeeded.
4. If loading failed, never save: you would overwrite real data with a blank template. Kick the player with a clear message.
5. Keep the data in memory while the player is in the server. Save about every 3 minutes (start each player at a different offset so saves do not all land at once), on `PlayerRemoving`, in `game:BindToClose` (the server waits 30 seconds for bound functions, which run in parallel), and right after anything the player paid for.
6. Lock the session. Two servers holding one player (a fast rejoin, a teleport) overwrite each other. Write a lock into the data inside the same `UpdateAsync` that loads it, refresh it on every save, and clear it when the player leaves.
7. Keep a `version` field. Add new fields by merging the template into loaded data ("reconcile"). Never delete the old key to migrate.
8. In Studio: File > Experience Settings > Security > "Enable Studio Access to API Services", or every call fails with error 403 (`StudioAccessToApisNotAllowed`).

## A module that does it (adapt the names; test by leaving and rejoining)

```lua
--!strict
local DataStoreService = game:GetService("DataStoreService")
local Players = game:GetService("Players")

local store = DataStoreService:GetDataStore("PlayerData_v1")
local LOCK_SECONDS = 600
local AUTOSAVE_SECONDS = 180

local TEMPLATE = { version = 1, coins = 0, level = 1 }
local sessions: { [Player]: { [string]: any } } = {}

local function reconcile(data: { [string]: any })
	for key, value in TEMPLATE do
		if data[key] == nil then
			data[key] = value
		end
	end
end

local function retry(label: string, fn: () -> any): (boolean, any)
	for attempt = 1, 4 do
		local ok, result = pcall(fn)
		if ok then
			return true, result
		end
		warn(`{label} failed ({attempt}/4): {result}`)
		if attempt < 4 then
			task.wait(2 ^ attempt + math.random())
		end
	end
	return false, nil
end

local function load(player: Player): boolean
	local key = `Player_{player.UserId}`
	local lockedByOther = false
	local ok, data = retry("load", function()
		return store:UpdateAsync(key, function(old)
			local value = old or {}
			local lock = value.__lock
			if lock and lock.jobId ~= game.JobId and os.time() - lock.at < LOCK_SECONDS then
				lockedByOther = true
				return nil -- cancel: another live server holds this player
			end
			lockedByOther = false
			value.__lock = { jobId = game.JobId, at = os.time() }
			return value
		end)
	end)
	if not ok or lockedByOther or typeof(data) ~= "table" then
		return false
	end
	reconcile(data)
	sessions[player] = data
	return true
end

local function save(player: Player, release: boolean)
	local data = sessions[player]
	if not data then
		return -- never saves what never loaded
	end
	local key = `Player_{player.UserId}`
	retry("save", function()
		return store:UpdateAsync(key, function(old)
			local lock = old and old.__lock
			if lock and lock.jobId ~= game.JobId and os.time() - lock.at < LOCK_SECONDS then
				return nil -- another server took over: do not overwrite
			end
			data.__lock = if release then nil else { jobId = game.JobId, at = os.time() }
			return data
		end)
	end)
end

Players.PlayerAdded:Connect(function(player: Player)
	if not load(player) then
		player:Kick("Your data could not be loaded. Please rejoin in a minute.")
		return
	end
	-- build leaderstats and the rest from sessions[player] here
end)

Players.PlayerRemoving:Connect(function(player: Player)
	save(player, true)
	sessions[player] = nil
end)

game:BindToClose(function()
	local pending = 0
	for player in sessions do
		pending += 1
		task.spawn(function()
			save(player, true)
			pending -= 1
		end)
	end
	while pending > 0 do
		task.wait()
	end
end)

task.spawn(function()
	while true do
		task.wait(AUTOSAVE_SECONDS)
		for player in sessions do
			task.spawn(save, player, false)
		end
	end
end)
```

Other scripts read and change `sessions[player]` through the module's own functions (return the table from the module); they never call the DataStore themselves. This hand-written lock is a starting point. A proven library (for example ProfileStore) is stronger for a big game; add a dependency only with the developer's agreement.

## Limits (as documented on 11 Nov 2026; the docs say limits may change, so check the class page)

- Names, keys and scopes: up to 50 characters. A value: up to 4,194,304 per key (about 4 MB, measured on its serialized size).
- Per server per minute: reads and writes `60 + numPlayers x 40`, lists `5 + numPlayers x 2`. `UpdateAsync` uses both the read and the write budget. Past the budget a request waits in a queue of 30, then fails with codes 301-306.
- Codes worth knowing: 105 `ValueTooLarge`, 403 `StudioAccessToApisNotAllowed`, 301-306 throttles, 502 `RequestRejected`.
- Saving on every change burns the budget: change the data in memory and save on the schedule above.

## OrderedDataStore (leaderboards)

`DataStoreService:GetOrderedDataStore("Wins")` stores whole numbers per key. Read the top with `GetSortedAsync(false, 10)` and `GetCurrentPage()`. Ordered writes have a small budget (`30 + numPlayers x 5` per minute) and lists `5 + numPlayers x 2`: update a player's score every minute or two, not on every point.

## MemoryStoreService (fast, temporary, shared by all servers, server-only)

Use it for matchmaking queues, live boards that reset, cross-server flags, caches. Never for progress. The structures are SortedMap (ordered by key, one partition), Queue (one partition; a read item stays invisible for `invisibilityTimeout`, default 30 seconds, until you remove it) and HashMap (spread across partitions).

As documented: a memory quota of `64 KB + 1.2 KB x users`; request units of `1000 + 120 x concurrent users` per minute for the experience; an item value up to 32 KB; a sorted map or queue holds up to 1,000,000 items and 100 MB; an expiration up to 3,888,000 seconds (45 days), also the default for `AddAsync` and `SetAsync`. `GetRangeAsync` costs one unit per item returned. A call from a client fails with `InvalidClientAccess`.

## MessagingService (live messages between servers, best effort)

`MessagingService:PublishAsync(topic, message)` and `SubscribeAsync(topic, callback)`. Delivery usually takes 1-2 seconds and is not guaranteed, so never use it for anything that must not be lost. Publish a small fact ("player X was banned"); the server that hears it reads the real data from a DataStore or MemoryStore.

As documented: a message up to 1 kB; messages sent per game server `600 + 240 x players` per minute; received per topic `40 + 80 x servers` per minute; received for the whole game `400 + 200 x servers` per minute; subscriptions per server `20 + 8 x players`, and 240 subscribe requests per minute per server; topic names of 1-80 characters.
