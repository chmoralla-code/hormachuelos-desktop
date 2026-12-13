/**
 * Chuelo, the app's 3D mascot: a round autumn leaf with big eyes and a curly
 * stem, peeking up from behind the middle of the leafy HORMACHUELOS title with
 * both hands gripping the top of the letters. Built from simple shapes with
 * Three.js and toon shading.
 *
 * Two layers make the grip real: the body is drawn on a canvas BEHIND the leaf
 * word and the hands on a canvas IN FRONT of it, both from the same camera.
 *
 * It acts on its own every few seconds - looks around, ducks behind the letters
 * and pops back up, waves, stretches, dances, yawns - and reacts to the user:
 * a hover gets a greeting, a click a spinning jump with falling leaves, and
 * typing in the message box makes it look down to read along.
 *
 * Three.js is loaded only when the mascot is shown, so startup never pays for
 * it. The loop stops and both GPU contexts are released as soon as the welcome
 * card leaves the page. No WebGL, or "reduce motion": a still pose, or nothing.
 */

import type * as THREE_NS from "three";
import "./mascot.css";
import { GRIP_Y, IDLE_ACTIONS, JUMP_TIME, REST_Y, greet, jump, rest, type Action } from "./mascot-actions";

type Three = typeof THREE_NS;

const COLORS = {
  body: 0xf07a2a,
  bodyDark: 0xc9531a,
  hand: 0xe8681f,
  stem: 0x6b3f1d,
  sprout: 0xe6a72a,
  eyeWhite: 0xffffff,
  pupil: 0x23140b,
  cheek: 0xff8f7a,
  mouth: 0x3a1d0c
};

/** Put Chuelo on `title` (the welcome card's h1). Safe to call when WebGL is missing. */
export function mountMascot(title: HTMLElement): void {
  if (title.querySelector(".mascot")) return;
  const back = document.createElement("div");
  back.className = "mascot mascot-back";
  back.setAttribute("aria-hidden", "true");
  const front = document.createElement("div");
  front.className = "mascot mascot-front";
  front.setAttribute("aria-hidden", "true");
  title.classList.add("has-mascot");
  title.append(back, front);
  const drop = () => {
    back.remove();
    front.remove();
    title.classList.remove("has-mascot");
  };
  void import("three")
    .then((THREE) => {
      if (back.isConnected) start(THREE, back, front, drop);
    })
    .catch((error) => {
      // A mascot that cannot draw is left out quietly; the title still shows.
      console.warn("mascot:", error);
      drop();
    });
}

// ── the model ────────────────────────────────────────────────────────────────

/** A three-step ramp, so the light falls in flat cartoon bands. */
function toonRamp(THREE: Three): THREE_NS.DataTexture {
  const ramp = new THREE.DataTexture(new Uint8Array([90, 170, 255]), 3, 1, THREE.RedFormat);
  ramp.minFilter = THREE.NearestFilter;
  ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  return ramp;
}

interface Rig {
  body: THREE_NS.Group;
  head: THREE_NS.Group;
  eyes: THREE_NS.Group[];
  pupils: THREE_NS.Mesh[];
  happyEyes: THREE_NS.Mesh[];
  stem: THREE_NS.Group;
  smile: THREE_NS.Mesh;
  openMouth: THREE_NS.Mesh;
  hands: [THREE_NS.Group, THREE_NS.Group];
}

function buildChuelo(THREE: Three): Rig {
  const ramp = toonRamp(THREE);
  const toon = (color: number) => new THREE.MeshToonMaterial({ color, gradientMap: ramp });
  const basic = (color: number) => new THREE.MeshBasicMaterial({ color });

  const body = new THREE.Group();
  const head = new THREE.Group();
  body.add(head);

  // The leaf body: a squashed sphere with a slightly pointed bottom.
  const shell = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), toon(COLORS.body));
  shell.scale.set(1, 1.08, 0.62);
  head.add(shell);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.55, 32), toon(COLORS.body));
  tip.position.y = -1.08;
  tip.rotation.x = Math.PI;
  tip.scale.z = 0.62;
  head.add(tip);
  // Leaf veins on the back, so a spin still reads as a leaf.
  const veinMaterial = toon(COLORS.bodyDark);
  const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.9, 8), veinMaterial);
  rib.position.z = -0.6;
  head.add(rib);
  for (const side of [-1, 1]) {
    for (const y of [-0.35, 0.2]) {
      const vein = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.7, 8), veinMaterial);
      vein.position.set(side * 0.3, y, -0.56);
      vein.rotation.z = side * -0.9;
      head.add(vein);
    }
  }

  // Eyes: white, a dark pupil, a catch-light. Each eye group squashes to blink or smile.
  const eyes: THREE_NS.Group[] = [];
  const pupils: THREE_NS.Mesh[] = [];
  for (const side of [-1, 1]) {
    const eye = new THREE.Group();
    eye.position.set(side * 0.33, 0.2, 0.5);
    const white = new THREE.Mesh(new THREE.SphereGeometry(0.22, 24, 16), toon(COLORS.eyeWhite));
    white.scale.z = 0.55;
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 14), basic(COLORS.pupil));
    pupil.position.z = 0.1;
    pupil.scale.z = 0.5;
    const shine = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), basic(0xffffff));
    shine.position.set(0.05, 0.06, 0.08);
    pupil.add(shine);
    eye.add(white, pupil);
    head.add(eye);
    eyes.push(eye);
    pupils.push(pupil);
  }
  // Happy eyes: "^ ^" arcs that take the open eyes' place when Chuelo smiles.
  const happyEyes: THREE_NS.Mesh[] = [];
  for (const side of [-1, 1]) {
    const arc = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.035, 8, 20, Math.PI), basic(COLORS.pupil));
    arc.position.set(side * 0.33, 0.14, 0.6);
    arc.visible = false;
    head.add(arc);
    happyEyes.push(arc);
  }

  // Rosy cheeks, a smile, and an open "o" mouth for surprise and yawns.
  for (const side of [-1, 1]) {
    const cheek = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 16, 10),
      new THREE.MeshBasicMaterial({ color: COLORS.cheek, transparent: true, opacity: 0.75 })
    );
    cheek.scale.set(1.2, 0.75, 0.25);
    cheek.position.set(side * 0.58, -0.06, 0.47);
    head.add(cheek);
  }
  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.028, 8, 20, Math.PI), basic(COLORS.mouth));
  smile.position.set(0, -0.08, 0.58);
  smile.rotation.z = Math.PI;
  head.add(smile);
  const openMouth = new THREE.Mesh(new THREE.SphereGeometry(0.1, 20, 14), basic(COLORS.mouth));
  openMouth.position.set(0, -0.12, 0.56);
  openMouth.scale.set(1, 1.2, 0.4);
  openMouth.visible = false;
  head.add(openMouth);

  // The curly stem on top, with a little sprout leaf.
  const stem = new THREE.Group();
  stem.position.y = 0.98;
  const curl = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.02, 0.28, 0),
    new THREE.Vector3(0.16, 0.5, 0),
    new THREE.Vector3(0.36, 0.5, 0),
    new THREE.Vector3(0.38, 0.33, 0),
    new THREE.Vector3(0.24, 0.3, 0)
  ]);
  stem.add(new THREE.Mesh(new THREE.TubeGeometry(curl, 40, 0.05, 10, false), toon(COLORS.stem)));
  const sprout = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 12), toon(COLORS.sprout));
  sprout.scale.set(1.4, 0.55, 0.35);
  sprout.position.set(-0.16, 0.36, 0);
  sprout.rotation.z = 0.5;
  stem.add(sprout);
  head.add(stem);

  // Mitten hands with a thumb. They live in the FRONT scene, over the letters.
  const makeHand = (side: number) => {
    const hand = new THREE.Group();
    const palm = new THREE.Mesh(new THREE.SphereGeometry(0.25, 20, 14), toon(COLORS.hand));
    palm.scale.set(1.25, 0.85, 0.75);
    const thumb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), toon(COLORS.hand));
    thumb.position.set(side * -0.26, 0.02, 0.08);
    // Finger lines, so the grip reads as a hand.
    for (const x of [-0.1, 0.0, 0.1]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.12, 0.02), basic(COLORS.bodyDark));
      line.position.set(x * side, -0.05, 0.19);
      hand.add(line);
    }
    hand.add(palm, thumb);
    return hand;
  };
  return { body, head, eyes, pupils, happyEyes, stem, smile, openMouth, hands: [makeHand(-1), makeHand(1)] };
}

interface FallingLeaf {
  mesh: THREE_NS.Mesh;
  velocity: THREE_NS.Vector3;
  spin: number;
  age: number;
}

// ── running it ───────────────────────────────────────────────────────────────

function start(THREE: Three, back: HTMLElement, front: HTMLElement, drop: () => void) {
  const renderers: THREE_NS.WebGLRenderer[] = [];
  try {
    for (const holder of [back, front]) {
      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor(0x000000, 0);
      holder.appendChild(renderer.domElement);
      renderers.push(renderer);
    }
  } catch {
    renderers.forEach((renderer) => renderer.dispose());
    drop(); // No WebGL on this PC: the title stands alone.
    return;
  }
  const [backRenderer, frontRenderer] = renderers;

  // The view reaches high above the letters (mascot.css: 9em tall) so the stem and
  // the jumps stay in frame; its bottom part is the same as the grip's.
  const camera = new THREE.PerspectiveCamera(38.7, 1, 0.1, 50);
  camera.position.set(0, 1.9, 6.4);
  camera.lookAt(0, 1.8, 0);
  const light = (scene: THREE_NS.Scene) => {
    scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
    sun.position.set(2.5, 4, 5);
    const rim = new THREE.DirectionalLight(0xffb070, 1.2);
    rim.position.set(-3, 2, -4);
    scene.add(sun, rim);
  };
  const backScene = new THREE.Scene();
  const frontScene = new THREE.Scene();
  light(backScene);
  light(frontScene);

  const rig = buildChuelo(THREE);
  backScene.add(rig.body);
  frontScene.add(...rig.hands);

  const resize = () => {
    const width = back.clientWidth || 1;
    const height = back.clientHeight || 1;
    for (const renderer of renderers) renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // A resize clears the canvases; the still pose has no loop to paint it again.
    redrawStill?.();
  };
  let redrawStill: (() => void) | null = null;
  resize();
  const watcher = new ResizeObserver(resize);
  watcher.observe(back);
  /** Undo steps run by dispose(), added as each listener is attached. */
  const cleanups: Array<() => void> = [() => watcher.disconnect()];

  const pose = rest();
  const draw = (blink: number, t: number) => {
    rig.body.position.set(0, pose.bodyY, 0);
    rig.body.rotation.set(0, pose.spin, pose.tilt);
    rig.head.rotation.set(pose.pitch, pose.yaw, 0);
    const breathe = 1 + Math.sin(t * 2.1) * 0.022;
    rig.head.scale.set(2 - pose.stretch, pose.stretch * breathe, 1);
    // Happy shows "^ ^" arcs; otherwise the open eyes, blinking, wide when surprised.
    const smiling = pose.happy > 0.55;
    const open = Math.max(0.08, blink + pose.wide * 0.25);
    for (const eye of rig.eyes) {
      eye.visible = !smiling;
      eye.scale.set(1 + pose.wide * 0.12, open, 1);
    }
    for (const arc of rig.happyEyes) arc.visible = smiling;
    rig.smile.visible = pose.mouth < 0.25;
    rig.openMouth.visible = !rig.smile.visible;
    rig.openMouth.scale.set(1, 0.6 + pose.mouth * 0.9, 0.4);
    rig.stem.rotation.z = Math.sin(t * 1.7) * 0.18 - pose.tilt * 0.8;
    rig.stem.rotation.x = Math.sin(t * 1.3) * 0.08;
    // Hands grip the letters, or ride with the body during a jump.
    const ride = pose.bodyY - REST_Y;
    rig.hands.forEach((hand, i) => {
      const [x, y] = i === 0 ? pose.leftHand : pose.rightHand;
      hand.position.set(x, y + ride * pose.handsWithBody, 0.72);
      hand.rotation.set(0, pose.spin * pose.handsWithBody, i === 1 ? pose.wave : 0);
    });
    backRenderer.render(backScene, camera);
    frontRenderer.render(frontScene, camera);
  };

  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still) {
    redrawStill = () => draw(1, 0);
    redrawStill();
    const check = window.setInterval(() => {
      if (!back.isConnected) {
        window.clearInterval(check);
        dispose();
      }
    }, 2000);
    return;
  }

  // Pointer: where the head looks when no action is steering it.
  const look = { x: 0, y: 0, tx: 0, ty: 0 };
  const onMove = (event: PointerEvent) => {
    const box = back.getBoundingClientRect();
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height * 0.35;
    look.tx = Math.max(-1, Math.min(1, (event.clientX - cx) / (window.innerWidth / 2)));
    look.ty = Math.max(-1, Math.min(1, (event.clientY - cy) / (window.innerHeight / 2)));
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  cleanups.push(() => window.removeEventListener("pointermove", onMove));

  // Typing in the message box: look down at it and read along for a moment.
  let readingUntil = 0;
  const onType = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "TEXTAREA" || target.isContentEditable)) readingUntil = performance.now() + 1800;
  };
  document.addEventListener("input", onType, true);
  cleanups.push(() => document.removeEventListener("input", onType, true));

  // Hover and click live on the front layer (it is on top of the letters).
  const target = front.querySelector("canvas") as HTMLCanvasElement;
  let hoverSince = -1;
  let jumpSince = -1;
  const leaves: FallingLeaf[] = [];
  const leafGeometry = new THREE.SphereGeometry(0.12, 12, 8);
  const tones = [COLORS.body, COLORS.sprout, COLORS.bodyDark, 0xd94a2b];
  target.addEventListener("pointerenter", () => (hoverSince = clock.elapsedTime));
  target.addEventListener("pointerleave", () => (hoverSince = -1));
  target.addEventListener("click", () => {
    if (jumpSince >= 0) return;
    jumpSince = clock.elapsedTime;
  });
  const burst = () => {
    for (let i = 0; i < 9; i++) {
      const mesh = new THREE.Mesh(leafGeometry, new THREE.MeshToonMaterial({ color: tones[i % tones.length], transparent: true }));
      mesh.scale.set(1.3, 0.5, 0.3);
      mesh.position.set(0, GRIP_Y + 0.2, 0.9);
      frontScene.add(mesh);
      const angle = (i / 9) * Math.PI * 2;
      leaves.push({
        mesh,
        velocity: new THREE.Vector3(Math.cos(angle) * 2, 1.6 + Math.random() * 1.4, 0.3),
        spin: (Math.random() - 0.5) * 9,
        age: 0
      });
    }
  };

  let action: Action | null = null;
  let actionSince = 0;
  let nextAction = 2.5;
  let lastAction = "";
  let nextBlink = 1.5 + Math.random() * 2.5;
  let blinkAt = -1;
  let landed = false;
  const smoothPose = rest();
  const clock = new THREE.Clock();

  backRenderer.setAnimationLoop(() => {
    // The welcome card left the page: stop, and give the GPU contexts back.
    if (!back.isConnected) {
      dispose();
      return;
    }
    // Hidden but still on the page (CLI mode hides the chat): draw nothing, so
    // the GPU does no work. A hidden window pauses the loop on its own.
    if (back.getClientRects().length === 0) {
      clock.getDelta();
      return;
    }
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    // Pick what to do: a jump beats a hover beats an idle action.
    Object.assign(pose, rest());
    if (jumpSince >= 0) {
      const since = t - jumpSince;
      jump(pose, since);
      if (since > 0.95 && !landed) {
        landed = true;
        burst();
      }
      if (since > JUMP_TIME) {
        jumpSince = -1;
        landed = false;
      }
    } else if (hoverSince >= 0) {
      greet(pose, t - hoverSince);
      action = null;
      nextAction = t + 2;
    } else {
      if (!action && t > nextAction) {
        const choices = IDLE_ACTIONS.filter((candidate) => candidate.name !== lastAction);
        action = choices[Math.floor(Math.random() * choices.length)];
        lastAction = action.name;
        actionSince = t;
      }
      if (action) {
        const since = t - actionSince;
        action.apply(pose, since);
        if (since > action.duration) {
          action = null;
          nextAction = t + 2.5 + Math.random() * 3;
        }
      }
    }

    // The head follows the pointer, or reads the message box while the user types.
    look.x += (look.tx - look.x) * Math.min(1, dt * 5);
    look.y += (look.ty - look.y) * Math.min(1, dt * 5);
    const reading = performance.now() < readingUntil && jumpSince < 0;
    const lookX = reading ? 0 : look.x;
    const lookY = reading ? 1 : look.y;
    pose.yaw += lookX * 0.55 * pose.follow;
    pose.pitch += lookY * (reading ? 0.38 : 0.26) * pose.follow;
    for (const pupil of rig.pupils) pupil.position.set(lookX * 0.07 * pose.follow, -lookY * 0.06 * pose.follow, 0.1);

    // Ease toward the pose, except where an action needs to be snappy (spin, wave).
    const ease = Math.min(1, dt * 12);
    for (const key of ["bodyY", "tilt", "yaw", "pitch", "stretch", "happy", "mouth", "wide"] as const) {
      smoothPose[key] += (pose[key] - smoothPose[key]) * ease;
      pose[key] = smoothPose[key];
    }
    for (const key of ["leftHand", "rightHand"] as const) {
      smoothPose[key] = [
        smoothPose[key][0] + (pose[key][0] - smoothPose[key][0]) * ease,
        smoothPose[key][1] + (pose[key][1] - smoothPose[key][1]) * ease
      ];
      pose[key] = smoothPose[key];
    }

    // Blink every few seconds.
    if (blinkAt < 0 && t > nextBlink) blinkAt = t;
    let blink = 1;
    if (blinkAt >= 0) {
      const phase = (t - blinkAt) / 0.16;
      blink = phase < 1 ? Math.abs(1 - phase * 2) : 1;
      if (phase >= 1) {
        blinkAt = -1;
        nextBlink = t + 2.5 + Math.random() * 3.5;
      }
    }

    // Loose leaves fall, spin and fade.
    for (let i = leaves.length - 1; i >= 0; i--) {
      const leaf = leaves[i];
      leaf.age += dt;
      leaf.velocity.y -= 6 * dt;
      leaf.velocity.x *= 0.98;
      leaf.mesh.position.addScaledVector(leaf.velocity, dt);
      leaf.mesh.rotation.z += leaf.spin * dt;
      (leaf.mesh.material as THREE_NS.MeshToonMaterial).opacity = Math.max(0, 1 - leaf.age / 1.3);
      if (leaf.age > 1.3) {
        frontScene.remove(leaf.mesh);
        (leaf.mesh.material as THREE_NS.Material).dispose();
        leaves.splice(i, 1);
      }
    }

    draw(blink, t);
  });

  function dispose() {
    backRenderer.setAnimationLoop(null);
    for (const undo of cleanups.splice(0)) undo();
    for (const scene of [backScene, frontScene]) {
      scene.traverse((node) => {
        const mesh = node as THREE_NS.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material as THREE_NS.Material | THREE_NS.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material?.dispose();
      });
    }
    for (const renderer of renderers) {
      renderer.dispose();
      renderer.forceContextLoss();
    }
    // Both layers go, so mountMascot can put a fresh Chuelo back when this
    // empty chat returns to the screen (chat.ts resumeScroll).
    drop();
  }
}
