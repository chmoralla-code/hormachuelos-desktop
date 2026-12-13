/**
 * Chuelo's moves (mascot.ts): pure functions of time that write a Pose, so
 * they are tested without Three.js or a page around them.
 */

/** World height of the letters' top edge: where the hands grip. */
export const GRIP_Y = 0.9;
/** Where the body rests: the whole face just above the letters. */
export const REST_Y = 1.52;
/** Hands' resting spots on the letters. */
export const HAND_X = 0.66;

// ── animation helpers ────────────────────────────────────────────────────────

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
/** A springy ease-out that overshoots a little, for pops and landings. */
const springOut = (x: number) => {
  const t = clamp01(x);
  return 1 - Math.cos(t * Math.PI * 2.5) * Math.exp(-t * 5.5);
};
/** The value at time `t` along `[time, value]` keys, eased between them. */
function track(t: number, keys: Array<[number, number]>): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i];
    const [t0, v0] = keys[i - 1];
    if (t <= t1) return v0 + (v1 - v0) * smooth((t - t0) / (t1 - t0 || 1));
  }
  return keys[keys.length - 1][1];
}

/** Everything an action can move. Each frame starts from REST and actions write over it. */
export interface Pose {
  bodyY: number;
  tilt: number;
  spin: number;
  yaw: number;
  pitch: number;
  /** 0..1: how much the head follows the pointer instead of the action's own yaw/pitch. */
  follow: number;
  stretch: number;
  happy: number;
  mouth: number;
  wide: number;
  leftHand: [number, number];
  rightHand: [number, number];
  wave: number;
  /** Hands ride along with the body instead of gripping (jumps). */
  handsWithBody: number;
}

export const rest = (): Pose => ({
  bodyY: REST_Y,
  tilt: 0,
  spin: 0,
  yaw: 0,
  pitch: 0,
  follow: 1,
  stretch: 1,
  happy: 0,
  mouth: 0,
  wide: 0,
  leftHand: [-HAND_X, GRIP_Y],
  rightHand: [HAND_X, GRIP_Y],
  wave: 0,
  handsWithBody: 0
});

export interface Action {
  name: string;
  duration: number;
  apply: (pose: Pose, t: number) => void;
}

/** The things Chuelo does on its own. `t` runs 0..duration seconds. */
export const IDLE_ACTIONS: Action[] = [
  {
    name: "look-around",
    duration: 3.2,
    apply: (pose, t) => {
      pose.follow = 1 - track(t, [[0, 0], [0.3, 1], [2.8, 1], [3.2, 0]]);
      pose.yaw = track(t, [[0, 0], [0.5, -0.75], [1.3, -0.75], [1.9, 0.75], [2.6, 0.75], [3.2, 0]]);
      pose.pitch = track(t, [[0, 0], [0.5, -0.12], [1.9, -0.12], [3.2, 0]]);
      pose.tilt = pose.yaw * -0.12;
    }
  },
  {
    name: "duck",
    duration: 2.6,
    apply: (pose, t) => {
      // Down behind the letters (hands keep gripping), a pause, then a surprised pop up.
      const down = smooth(t / 0.35);
      const up = t > 1.25 ? springOut((t - 1.25) / 1.0) : 0;
      pose.bodyY = REST_Y - 1.5 * down + 1.5 * up;
      pose.wide = t > 1.25 ? track(t, [[1.25, 1], [2.0, 1], [2.6, 0]]) : 0;
      pose.mouth = t > 1.25 ? track(t, [[1.25, 1], [1.9, 1], [2.4, 0]]) : 0;
      pose.stretch = 1 + (t > 1.25 ? Math.sin(clamp01((t - 1.25) / 0.5) * Math.PI) * 0.12 : 0);
    }
  },
  {
    name: "wave",
    duration: 2.6,
    apply: (pose, t) => {
      const lift = track(t, [[0, 0], [0.35, 1], [2.2, 1], [2.6, 0]]);
      pose.rightHand = [HAND_X + 0.42 * lift, GRIP_Y + 0.95 * lift];
      pose.wave = lift * Math.sin(t * 13) * 0.55;
      pose.happy = lift;
      pose.tilt = -0.12 * lift;
      pose.bodyY = REST_Y + 0.12 * lift;
    }
  },
  {
    name: "stretch",
    duration: 2.4,
    apply: (pose, t) => {
      const up = track(t, [[0, 0], [0.6, 1], [1.5, 1], [1.8, 0]]);
      const settle = t > 1.8 ? Math.sin(clamp01((t - 1.8) / 0.6) * Math.PI * 2) * 0.05 * (1 - clamp01((t - 1.8) / 0.6)) : 0;
      pose.bodyY = REST_Y + 0.38 * up + settle;
      pose.stretch = 1 + 0.12 * up;
      pose.happy = up * 0.8;
      pose.mouth = up * 0.5;
      pose.follow = 1 - up;
      pose.pitch = -0.2 * up;
    }
  },
  {
    name: "dance",
    duration: 2.2,
    apply: (pose, t) => {
      const on = track(t, [[0, 0], [0.2, 1], [1.9, 1], [2.2, 0]]);
      pose.tilt = Math.sin(t * 10) * 0.22 * on;
      pose.bodyY = REST_Y + Math.abs(Math.sin(t * 10)) * 0.14 * on;
      pose.happy = on;
      pose.leftHand = [-HAND_X, GRIP_Y + Math.max(0, Math.sin(t * 10)) * 0.12 * on];
      pose.rightHand = [HAND_X, GRIP_Y + Math.max(0, -Math.sin(t * 10)) * 0.12 * on];
    }
  },
  {
    name: "yawn",
    duration: 2.8,
    apply: (pose, t) => {
      const open = track(t, [[0, 0], [0.6, 1], [1.7, 1], [2.1, 0]]);
      pose.mouth = open * 1.2;
      pose.happy = open;
      pose.pitch = -0.22 * open;
      pose.follow = 1 - open;
      pose.stretch = 1 + 0.06 * open;
      // A little shake awake at the end.
      if (t > 2.1) pose.yaw = Math.sin((t - 2.1) * 30) * 0.15 * (1 - clamp01((t - 2.1) / 0.7));
    }
  }
];

/** A hover: pop up a bit, smile and wave for as long as the pointer stays. */
export const greet = (pose: Pose, t: number) => {
  const on = smooth(t / 0.3);
  pose.bodyY = REST_Y + 0.22 * on;
  pose.happy = on;
  pose.rightHand = [HAND_X + 0.42 * on, GRIP_Y + 0.95 * on];
  pose.wave = on * Math.sin(t * 13) * 0.55;
};

/** A click: let go, jump with a full spin, land back on the letters. */
export const JUMP_TIME = 1.25;
export const jump = (pose: Pose, t: number) => {
  const air = clamp01(t / 0.95);
  pose.bodyY = REST_Y + Math.sin(air * Math.PI) * 1.25;
  pose.spin = smooth(air) * Math.PI * 2;
  pose.handsWithBody = track(t, [[0, 0], [0.12, 1], [0.85, 1], [1.0, 0]]);
  pose.happy = 1;
  pose.mouth = track(t, [[0, 0], [0.2, 0.9], [0.8, 0.9], [1.0, 0]]);
  // Squash on landing.
  pose.stretch = t > 0.95 ? 1 - Math.sin(clamp01((t - 0.95) / 0.3) * Math.PI) * 0.14 : 1 + 0.08 * Math.sin(air * Math.PI);
};
