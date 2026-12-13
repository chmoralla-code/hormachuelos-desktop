# 3D games (shooter, racing, platformer, flying, top-down)

A 3D game feels broken for the same few reasons in every genre: the player
falls through the floor, moves at different speeds on different screens, the
camera clips into walls, or there is no clear goal. Build these parts first,
then the fun.

## Game structure

- States: `title -> playing -> paused -> over`, one variable, one screen each
  (HTML overlays on top of the canvas are easiest). Esc / losing focus pauses.
- One `update(dt)` for game logic, one render. Everything that moves
  multiplies by `dt` - speeds are per second, never per frame.
- Physics at a fixed step for stable jumps and collisions:
  ```js
  const STEP = 1 / 60; let acc = 0;
  function update(dt) {
    acc += dt;
    while (acc >= STEP) { physics(STEP); acc -= STEP; }
    updateVisuals(dt);
  }
  ```
- Restart must reset everything (positions, score, enemies, timers) - build
  the level in a `startGame()` and call it again, instead of reloading.
- Score, health, ammo, timer, lap in an HTML HUD. Sounds with WebAudio, started
  after the first click (browsers block audio before).

## Collision and physics

- Simple games: axis-aligned boxes (`THREE.Box3`) or spheres. Move one axis at
  a time and push back out of whatever you hit - the player slides along walls
  instead of sticking or tunnelling.
- Ground: raycast down from the player (or check against a height function)
  each step; on ground, zero the fall speed and allow a jump. Gravity about
  -25 to -30 m/s^2 feels right for games (real 9.8 feels floaty).
- Fast things (bullets, cars at speed) can skip through thin walls in one
  step: raycast along the move, or take smaller steps.
- Rolling, stacking, ragdolls, vehicles with suspension: use a physics
  library (`cannon-es` or `@dimforge/rapier3d-compat`) and copy each body's
  position and quaternion onto its mesh every frame. Do not write a rigid-body
  engine by hand.

## Camera

- First-person: camera at eye height (about 1.6) inside the player body;
  pitch clamped to just under +-90 degrees; yaw on a parent object, pitch on the
  camera (`rotation.order = "YXZ"` if on one object), or it rolls.
- Third-person / chase: the camera follows a point behind and above the
  target, smoothed with `camera.position.lerp(goal, 1 - Math.exp(-8 * dt))`,
  and looks at the target. Raycast from target to camera and pull it in when
  a wall is between, so it never sees through walls.
- Top-down: fixed angle (about 50-60 degrees down), follows the player smoothly.

## Genre notes

- **Shooter:** hitscan with a raycast from the camera centre; muzzle flash and
  hit marker for feedback; enemies with a simple state (idle -> chase ->
  attack) and a cooldown; spawn waves away from the player's view.
- **Racing:** speed, steering angle that shrinks at high speed, drag and
  grip; the car turns around its rear axle; a track from a
  `CatmullRomCurve3` (road mesh along it, checkpoints in order so laps
  cannot be cut); a lap timer and a countdown start.
- **Platformer:** coyote time (jump allowed ~0.1 s after leaving a ledge),
  jump buffering, a shadow blob under the player to judge landing, checkpoints
  and a respawn below a kill height.
- **Flying:** pitch / roll / yaw on a quaternion (no gimbal lock), speed
  limits, ground and boundary collision, a horizon that stays readable.
- **Endless runner / arcade:** move the world toward the player and recycle
  pieces from a pool instead of creating new ones forever.

## Before you say it is done

Do the on-screen check in the skill's main page, and also play it: start,
move in every direction, jump, hit a wall, collect / shoot / finish once,
lose once, restart. Watch for the player falling through the floor, the
camera inside walls, speed changing with frame rate, and anything left over
after a restart.
