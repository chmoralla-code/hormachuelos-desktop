---
name: roblox-gameplay
description: Use for Roblox gameplay systems - obbies, checkpoints, kill bricks, moving platforms, leaderstats, sword combat, NPC enemies with pathfinding, respawn, rounds. Server-checked patterns that hold up.
---

# Roblox gameplay patterns

Open `roblox-core` first for the service map and the rules. Every pattern here puts the decision on the server (see `roblox-security`).

## Obby (stages, checkpoints, hazards)

Build a folder `Workspace.Stages` with one Model per stage in order (`Stage01`, `Stage02`, ...), a folder `Workspace.Checkpoints` of `SpawnLocation` parts named `1`, `2`, ... and a finish pad. Ramp the difficulty: one new idea per stage, then a stage that mixes them. A new player should reach stage 3 in the first two minutes, so stages 1-3 are easy.

- Checkpoint: a `SpawnLocation` with `Neutral = true` (needed for `Player.RespawnLocation`; otherwise its `TeamColor` must match the player's team). Set `Duration = 0` so spawning does not wrap the player in a ForceField for the default 10 seconds.
- `leaderstats`: a Folder named exactly `leaderstats` inside the Player, holding an IntValue `Stage`; the leaderboard shows it. Fill it in before you parent it to the player.
- Kill brick: on `Touched`, find the Humanoid and set `humanoid.Health = 0` (server Script).
- Moving platforms and spinners: anchored parts moved by the server with `TweenService` (`Enum.EasingStyle.Linear`, `RepeatCount = -1`, `Reverses = true`). A player standing on a tweened anchored part rides it. Do not move parts with a per-frame server loop.
- Falling off: put a kill plane (a large transparent anchored part with a kill script) below the course. `Players.RespawnTime` is 5 seconds by default.
- Anti-skip: accept only `stage == current + 1` (below), and put a kill plane under shortcuts.

```lua
local Players = game:GetService("Players")
local checkpoints = workspace:WaitForChild("Checkpoints")

Players.PlayerAdded:Connect(function(player)
	local stats = Instance.new("Folder")
	stats.Name = "leaderstats"
	local stage = Instance.new("IntValue")
	stage.Name = "Stage"
	stage.Value = 0
	stage.Parent = stats
	stats.Parent = player
end)

for _, pad in checkpoints:GetChildren() do
	if pad:IsA("SpawnLocation") then
		pad.Touched:Connect(function(hit)
			local player = Players:GetPlayerFromCharacter(hit.Parent)
			local number = tonumber(pad.Name)
			local stats = player and player:FindFirstChild("leaderstats")
			local stage = stats and stats:FindFirstChild("Stage")
			if player and number and stage and stage:IsA("IntValue") and number == stage.Value + 1 then
				stage.Value = number
				player.RespawnLocation = pad
			end
		end)
	end
end
```

## Sword combat (server decides every hit)

Put a server Script inside the Tool. `Tool.Activated` fires on the server for the player holding it, so nothing needs a RemoteEvent and nothing is forgeable except spamming, which the cooldown stops. Play the swing animation from a LocalScript. The hit test is a box in front of the character, not `Touched` (which misses and double-fires).

```lua
local tool = script.Parent
local COOLDOWN, DAMAGE, REACH = 0.6, 20, 6
local lastSwing = 0

tool.Activated:Connect(function()
	local now = os.clock()
	if now - lastSwing < COOLDOWN then return end
	lastSwing = now
	local character = tool.Parent
	if not character or not character:IsA("Model") then return end -- not equipped
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	local root = character:FindFirstChild("HumanoidRootPart")
	if not humanoid or humanoid.Health <= 0 or not root or not root:IsA("BasePart") then return end

	local params = OverlapParams.new()
	params.FilterType = Enum.RaycastFilterType.Exclude
	params.FilterDescendantsInstances = { character }
	local box = root.CFrame * CFrame.new(0, 0, -REACH / 2)
	local hurt = {}
	for _, part in workspace:GetPartBoundsInBox(box, Vector3.new(5, 5, REACH), params) do
		local model = part:FindFirstAncestorOfClass("Model")
		local target = model and model:FindFirstChildOfClass("Humanoid")
		if model and target and target.Health > 0 and not hurt[model] then
			hurt[model] = true
			target:TakeDamage(DAMAGE)
		end
	end
end)
```

`GetPartBoundsInBox` tests bounding boxes, not exact shapes. `Humanoid:TakeDamage` does nothing to a Humanoid inside a ForceField; setting `Health` directly does. For a ranged weapon use `workspace:Raycast(origin, direction, raycastParams)` on the server (the direction's length is the range), check the origin is near the shooter, and ignore the shooter's own character.

## NPC enemy (patrol, chase, attack, die, respawn)

A small state machine in one server Script per NPC, ticking every 0.2-0.5 seconds, not every frame:

1. Patrol: walk between a few waypoint parts with `Humanoid:MoveTo`.
2. Chase: when a player's character is inside the aggro radius (`(root.Position - target.Position).Magnitude`), compute a path and follow it; recompute every half second or so, not every frame.
3. Attack: inside reach and off cooldown, `TakeDamage` the target.
4. Die: on `humanoid.Died`, drop the reward (server-side), `Debris:AddItem(npc, 3)`, and respawn by cloning a template from `ServerStorage` after a delay.

Give the NPC to the server: `root:SetNetworkOwner(nil)` (not possible on anchored parts), so a nearby client cannot steer it.

```lua
local PathfindingService = game:GetService("PathfindingService")

local function chase(npc: Model, target: BasePart)
	local humanoid = npc:FindFirstChildOfClass("Humanoid")
	local root = npc.PrimaryPart
	if not humanoid or not root then return end
	local path = PathfindingService:CreatePath({ AgentRadius = 2, AgentHeight = 5, AgentCanJump = true })
	local ok = pcall(function()
		path:ComputeAsync(root.Position, target.Position)
	end)
	if not ok or path.Status ~= Enum.PathStatus.Success then return end
	for _, waypoint in path:GetWaypoints() do
		if waypoint.Action == Enum.PathWaypointAction.Jump then
			humanoid.Jump = true
		end
		humanoid:MoveTo(waypoint.Position)
		humanoid.MoveToFinished:Wait()
	end
end
```

`CreatePath` defaults are `AgentRadius` 2, `AgentHeight` 5, `AgentCanJump` true, `AgentCanClimb` false, `WaypointSpacing` 4. `ComputeAsync` yields, so wrap it in `pcall`. `Path.Blocked` fires when something blocks the path, possibly behind the NPC; recompute then. An NPC that stands still is usually a failed path: log `path.Status`.

## Rounds and arenas

A loop on the server: intermission (a `StringValue` or `IntValue` in `ReplicatedStorage` that the HUD reads), pick a map, move players with `character:PivotTo(spawn.CFrame + Vector3.new(0, 3, 0))`, run the timer, decide winners, award, clean up the map, repeat. Keep state in values the UI can watch, never in the UI.

## Respawning

`Players.CharacterAutoLoads` is true by default; set it false only when you spawn players yourself with `player:LoadCharacterAsync()`. Do not call it again for a player until `CharacterAppearanceLoaded` has fired.

## Test it

Play in Studio with 2 players (Test tab, Clients and Servers). Die, respawn, rejoin. Check the Output for errors and that nothing keeps firing after a player leaves.
