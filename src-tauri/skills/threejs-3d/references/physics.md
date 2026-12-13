# Physics - Rapier done properly

`references/realistic.md` has the init and fixed-step loop (`startPhysics`,
`stepPhysics`) - this page is everything past falling boxes. The split that
matters first:

- **Kinematic body** - you set its position; the world reports what it hit.
  The player character, moving platforms, doors.
- **Dynamic body** - forces and impulses move it. Props, debris, vehicles'
  chassis, anything that should fall, roll or stack.
- **Fixed body** - never moves, collides forever. The world.

Hand-rolled AABB from `references/games.md` is still right for a simple
walker or a voxel grid. Open this page when bodies must stack, roll, swing,
drive or trigger.

## The character controller - walking that does not fall over

A dynamic capsule for a player fights you forever (tips over, bounces,
snags). Rapier ships the kinematic controller every game actually uses:

```js
// once - after startPhysics() from realistic.md
const controller = world.createCharacterController(0.01);   // skin offset
controller.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(45));
controller.setMinSlopeSlideAngle(THREE.MathUtils.degToRad(50));
controller.enableAutostep(0.4, 0.2, true);                  // stairs just work
controller.enableSnapToGround(0.3);                         // no floaty crests
controller.setApplyImpulsesToDynamicBodies(true);           // player pushes props

const body = world.createRigidBody(
  RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1.2, 0));
const collider = world.createCollider(
  RAPIER.ColliderDesc.capsule(0.6, 0.35), body);            // halfHeight, radius

// per fixed step - input already turned into a desired velocity
const wanted = { x: vel.x * STEP, y: vel.y * STEP, z: vel.z * STEP };
controller.computeColliderMovement(collider, wanted);
const m = controller.computedMovement();
const p = body.translation();
body.setNextKinematicTranslation(p.x + m.x, p.y + m.y, p.z + m.z);
vel.y = controller.computedGrounded() ? 0 : vel.y - 25 * STEP;   // your gravity
```

You still own velocity, gravity and jumping; Rapier owns walls, stairs,
slopes and standing on moving things - that is exactly the hard half.
`computedGrounded()` drives jump permission, landing sounds and animation.
Push the body's translation onto the camera/mesh each frame.

## A vehicle that grips

Use the raycast vehicle - suspension and wheel contact are done for you:

```js
const chassis = world.createRigidBody(
  RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1.5, 0));
world.createCollider(RAPIER.ColliderDesc.cuboid(1.0, 0.3, 2.0), chassis)
  .setMass(1200);

const vehicle = world.createVehicleController(chassis);
const wheelPos = [[-0.8, -0.2, 1.2], [0.8, -0.2, 1.2], [-0.8, -0.2, -1.4], [0.8, -0.2, -1.4]];
for (const [x, y, z] of wheelPos) {
  vehicle.addWheel({ x, y, z }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, 0.35, 0.33);
}
const tune = (i) => {
  vehicle.setWheelSuspensionStiffness(i, 24);
  vehicle.setWheelSuspensionCompression(i, 0.82);
  vehicle.setWheelSuspensionRelaxation(i, 0.88);
  vehicle.setWheelFrictionSlip(i, 2.0);      // grip: lower drifts
  vehicle.setWheelMaxSuspensionTravel(i, 0.4);
};
wheelPos.forEach((_, i) => tune(i));

// per fixed step:
vehicle.setWheelEngineForce(2, throttle * 4);  // rear wheels drive
vehicle.setWheelEngineForce(3, throttle * 4);
vehicle.setWheelSteering(0, steer * 0.6);      // front wheels steer
vehicle.setWheelSteering(1, steer * 0.6);
vehicle.updateVehicle(STEP);
// wheel visuals: vehicle.wheelSuspensionLength(i) + wheel radius -> mesh y
```

Steering shrinks with speed (`steer *= clamp(1 - speed / 40, 0.3, 1)`),
the chassis sits between the wheels, and the whole car turns around its
rear axle - all three are what make it feel like a car and not a sled.

## Sensors - pickups, triggers, kill zones

```js
// on the collider that is a trigger (coin, zone, lap gate):
collider.setSensor(true);
collider.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

// an EventQueue reports pairs once they exist:
const events = new RAPIER.EventQueue(true);
// step with it: world.step(events)  (pass it inside stepPhysics)
events.drainCollisionEvents((a, b, started) => {
  if (!started) return;                        // began touching, not ended
  // a/b are collider handles - keep a Map<handle, thing> to find the coin
});
```

## Collision groups - who may touch whom

One bitmask: upper 16 bits = what I am, lower 16 = what I touch.

```js
const G = { WORLD: 0x1, PLAYER: 0x2, ENEMY: 0x4, ITEM: 0x8, RAY: 0x10 };
// enemies touch world+player+enemies but never items:
collider.setCollisionGroups((G.ENEMY << 16) | (G.WORLD | G.PLAYER | G.ENEMY));
```

## Rays - ground checks, line of sight, hitscan

```js
const hit = world.castRay(new RAPIER.Ray({ x: 0, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }),
  20, true, (G.RAY << 16) | G.WORLD);
if (hit) const toi = hit.timeOfImpact;          // (.toi on older builds)
```

Use it for "is there floor under the ledge", AI line of sight, and bullets -
a ray hits instantly and never tunnels.

## Joints, briefly

`world.createImpulseJoint(params, bodyA, bodyB, true)`:
`RAPIER.JointData.revolute(anchorA, anchorB, axis)` for doors and wheels,
`spherical` for ragdoll limbs and towed things, `fixed` to weld, `rope` for
swings and cables. Anchors are in each body's local space.

## The mistakes that look like bugs

- **Tunnelling** (fast body through a thin wall): `desc.setCcdEnabled(true)`
  on the fast body, or thicken the wall.
- **Teleport ignored**: `body.setTranslation({ x, y, z }, true)` - the true
  wakes the body; a sleeping body does not move.
- **Bodies never settle / CPU crawling**: leave Rapier's sleeping alone; do
  not `wakeUp` every frame, and reuse - never create bodies per frame.
- **Kinematic platforms drop the player**: move them with
  `setNextKinematicTranslation`, not `setTranslation`, so contact resolves.
- **Explosion of bodies**: restitution piles up - keep it <= 0.3 and give
  stacked things `linearDamping`/`angularDamping` ~0.05-0.2.

## Before you say it is done

Play the physics: the player climbs stairs and slopes without stutter, a
dynamic prop pushed by the player actually moves, pickups trigger exactly
once, fast things do not pass through walls, stacked things settle to rest,
and the framerate holds with thirty bodies awake at once.
