# Gameplay AI - enemies that feel fair, not psychic

Good game AI is not smart; it is *legible*. The player must be able to read
what an enemy is about to do and feel their win was earned. That means state
machines you can see, attacks that telegraph, and deliberate stupidity in
the right places.

## State machines first - the enemy skeleton

```js
function set(e, s) {
  e.state = s;
  e.t = { windup: 0.4, recover: 0.6, search: 3 }[s] ?? 0;   // time in state
}
function think(e, dt, player, sees) {
  e.t -= dt; e.cool = Math.max(0, (e.cool ?? 0) - dt);
  const d = e.pos.distanceTo(player.pos);
  switch (e.state) {
    case "patrol":
      if (sees(e, player)) set(e, "chase");
      else { moveAlong(e.path, e.speed * 0.5, dt); }
      break;
    case "chase":
      if (!sees(e, player)) set(e, "search");
      else if (d < e.range && e.cool <= 0) set(e, "windup");
      else steerSeek(e, player.pos, e.speed, dt);
      break;
    case "windup":                      // the telegraph - play tell animation
      if (e.t <= 0) { attack(e, player); set(e, "recover"); }
      break;
    case "recover":                     // the punishable window
      if (e.t <= 0) { e.cool = 0.8; set(e, "chase"); }
      break;
    case "search":                      // go to last-seen spot, look, give up
      if (sees(e, player)) set(e, "chase");
      else if (e.t <= 0) set(e, "patrol");
      else steerSeek(e, e.lastSeen, e.speed * 0.7, dt);
      break;
  }
}
```

Patrol/chase/windup/recover/search covers most enemies. Add `hurt` (brief
flinch, interrupts windup) and `dead`. Bosses are the same machine with more
attack states picked by range and health phase.

## Steering - movement without paths

One line each, summed into a velocity:

- **seek** `v = normalize(target - pos) * speed`
- **flee** seek away; **arrive** seek with speed scaled by `dist / slowRadius`
- **wander** target a point on a circle ahead of the agent, jittered per frame
- **separate** from neighbours: sum of `normalize(pos - other) * k / dist`
- **avoid walls**: short forward raycast; on hit, steer along the wall

## Seeing and hearing - the fairness inputs

`sees(e, player)` = within `e.viewDist` **and** inside `e.viewAngle`
(`forward.dot(dirToPlayer) > cos(angle)`) **and** line of sight - a raycast
in Rapier (`references/physics.md`) or a grid walk in a tile world. No LOS
check is how you get enemies that shoot through walls - the most common
"the AI cheats" complaint. Sound: firing or running within a radius counts
as being seen; sneaking does not.

## Pathfinding - A* on a grid, when steering is not enough

```js
// grid[y][x]: 1 = walkable. Returns cells start -> goal, or null.
function astar(grid, sx, sy, tx, ty) {
  const W = grid[0].length, H = grid.length, key = (x, y) => y * W + x;
  const open = [[sx, sy]], came = new Map(),
    g = new Map([[key(sx, sy), 0]]),
    f = new Map([[key(sx, sy), Math.hypot(tx - sx, ty - sy)]]);
  while (open.length) {
    open.sort((a, b) => f.get(key(...a)) - f.get(key(...b)));
    const [x, y] = open.shift();
    if (x === tx && y === ty) {
      const path = [[x, y]];
      let k = key(x, y);
      while (came.has(k)) { k = came.get(k); path.unshift([k % W, Math.floor(k / W)]); }
      return path;
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || !grid[ny][nx]) continue;
      const ng = g.get(key(x, y)) + 1;
      if (ng < (g.get(key(nx, ny)) ?? Infinity)) {
        came.set(key(nx, ny), key(x, y));
        g.set(key(nx, ny), ng);
        f.set(key(nx, ny), ng + Math.hypot(tx - nx, ty - ny));
        if (!open.some(([ox, oy]) => ox === nx && oy === ny)) open.push([nx, ny]);
      }
    }
  }
  return null;
}
```

For a voxel world run it on a 2D walkability slice per floor level, or jump
points are overkill. **Repath at 4-8 Hz, not every frame** - and stagger
enemies so they don't all repath the same tick.

## Fairness - the rules that make it feel good

- **Telegraph every attack**: windup >= 0.3 s with a visible/audible tell.
  Instant attacks feel like bugs.
- **Attack tokens**: at most 1-2 enemies may attack the player at once;
  others circle or wait (`if (attackers >= 2) set(e, "circle")`). Ten
  simultaneous attackers is a wall, not a challenge.
- **Aim error**: spread enemy shots a few degrees; scale it with distance
  and whether the player is moving. Perfect aim is never fun to face.
- **Reaction time**: first shot after spotting has a 0.3-0.5 s delay - the
  player always gets the first honest chance.
- **Cooldowns and recovery**: every attack is followed by a window where
  the player can punish. No window = no fun.

## Spawning and pacing

- Spawn off-screen or outside the player's view frustum - never in the
  player's face.
- Waves: `count = 3 + Math.floor(wave * 1.5)`, hit points +10%/wave,
  a breather wave every 3-4, a hard cap alive at once (8-12).
- A director if you want it to feel crafted: a budget that refills over
  time; cheap grunts cost little, heavies cost more, and the director only
  spends - pressure rises and relaxes instead of staying flat.
- Racing/versus AI: rubber-band subtly - cap the AI's speed at
  `playerSpeed * (behind ? 1.08 : 0.94)` so races stay close.

## Before you say it is done

Play it: enemies lose you when you break line of sight (search, not
teleport); every attack has a readable windup; you are never hit by more
than two at once; enemies miss sometimes; nothing shoots through walls;
and the pressure breathes - calm, spike, calm - instead of staying pinned.
