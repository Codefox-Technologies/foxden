import { ease, type FoxAction, type FoxPose } from "./fox-motion.ts";

/**
 * The fox's live layer: what the pointer does to it, on top of whatever scripted gesture is playing. Pure; Fox.tsx
 * feeds it the pointer each frame and draws `composePose`. A click is a push to the springs, not a clip that
 * plays, so several stack. A sleeper never gets up, and an idle fidget never turns the head, so the fox does not
 * look up at you unasked.
 */

/** Where the head is on the 60 x 36 px perch, facing right. */
export const FOX_HEAD = { x: 48, y: 14 } as const;
/** Where the front paw is, relative to the head. */
const PAW = { x: -6, y: 19 } as const;

export type Spring = { value: number; velocity: number };

/** `dt` in seconds. Substepped so a slow frame cannot make a stiff spring blow up. */
export function stepSpring(s: Spring, target: number, dt: number, stiffness: number, damping: number) {
  const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    s.velocity += ((target - s.value) * stiffness - s.velocity * damping) * h;
    s.value += s.velocity * h;
  }
}

const CHANNELS = ["look", "focus", "turn", "tilt", "paw", "ear", "duck", "held", "stir", "dx", "dy", "swing"] as const;
type Channel = (typeof CHANNELS)[number];

export type FoxLive = Record<Channel, Spring> & {
  /** Leg phase while it is carried: the pedalling runs off its own clock. */
  flail: number;
  /** Eyes shut this frame (a flinch). */
  blink: number;
  /**
   * Clock times, in seconds, until which a click's effect holds. A `wink` is an idle blink. `stop` is a hitstop:
   * until then nothing moves. `look` is a hider's look round.
   */
  until: { back: number; blink: number; wink: number; duck: number; stir: number; paw: number; stop: number; look: number };
  /** How worked up repeated pokes have made it, and when that was measured. */
  excite: number;
  excitedAt: number;
  /** A hider's eyes are up over its edge, and whether it has ever risked that: once per fox. */
  peeking: boolean;
  lookedRound: boolean;
};

export function foxLive(): FoxLive {
  const live = {
    flail: 0,
    blink: 0,
    until: { back: 0, blink: 0, wink: 0, duck: 0, stir: 0, paw: 0, stop: 0, look: 0 },
    excite: 0,
    excitedAt: 0,
    peeking: false,
    lookedRound: false,
  } as FoxLive;
  for (const c of CHANNELS) live[c] = { value: c === "turn" || c === "focus" ? 1 : 0, velocity: 0 };
  return live;
}

export type FoxInput = {
  /** A hovering pointer relative to the head, in px, with x positive in the
   *  direction the fox faces. Null when there is none, or it is a finger. */
  pointer: { x: number; y: number } | null;
  /** While it is carried: how far from home, in px, and the pointer's
   *  horizontal speed in px/s. Null otherwise. */
  drag: { x: number; y: number; vx: number } | null;
  /** A scripted gesture is playing; the head gives way to it. */
  playing: boolean;
  /** Perched behind an edge: it ducks rather than bats or gets carried. */
  hider: boolean;
  /** Seconds, on the same clock `foxPoke` is given. */
  time: number;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** One to one for a small pull of `d` px, then harder and harder, never past `max`. */
export const leash = (d: number, max: number) => max * Math.tanh(d / max);
/** The leash, in fox px. */
export const REACH = { x: 30, up: 24, down: 5 } as const;

/** How much attention a pointer this far from the head gets: all of it
 *  inside 110px, none beyond 260px. */
export const attention = (distance: number) => 1 - ease((distance - 110) / 150);

/** Fully while pokes keep coming, settling back over the last second. */
const stirring = (live: FoxLive, time: number) => clamp(live.until.stir - time, 0, 1);

export function foxTargets(input: FoxInput, live: FoxLive): Record<Channel, number> {
  const { pointer: p, drag, playing, hider, time } = input;
  const distance = p ? Math.hypot(p.x, p.y) : Infinity;
  // A hider looking round: left, then right, then back to you.
  const peeking = hider && live.peeking;
  const looking = peeking && time < live.until.look;
  const round = looking ? Math.sin((1 - (live.until.look - time) / LOOK_ROUND) * Math.PI * 2) : 0;
  // 0 is profile, 1 looking at you, 2 over its shoulder; every step between is a real head turn (foxHead). A tugged
  // tail holds it back.
  const turn = time < live.until.back ? 2 : looking ? 1 - 0.45 * round : p ? clamp(1 - p.x / 70, 0, 2) : 1;
  // A head turned the other way tips the other way to look up.
  const facing = clamp(3 - 2 * turn, -1, 1);
  const batting = !!p && !drag && !hider && Math.hypot(p.x - PAW.x, p.y - PAW.y) < 38;
  return {
    // A click it is still reacting to holds its attention, pointer or not.
    look: drag || looking || time < Math.max(live.until.back, live.until.blink, live.until.paw) ? 1 : attention(distance),
    focus: playing ? 0 : 1,
    turn,
    tilt: p ? clamp(p.y / 5, -16, 16) * facing : 0,
    paw: batting ? 15 + 6 * Math.sin(time * 13) : time < live.until.paw ? 14 : 0,
    ear: 2 * attention(distance),
    duck: hider && (distance < 85 || time < live.until.duck) ? 17 : peeking ? -PEEK_RISE : 0,
    held: drag ? 1 : 0,
    stir: stirring(live, time),
    dx: drag ? leash(drag.x, REACH.x) : 0,
    dy: drag ? leash(drag.y, drag.y < 0 ? REACH.up : REACH.down) : 0,
    swing: drag ? clamp(-drag.vx * 0.05, -25, 25) : 0,
  };
}

// Stiffness and damping per channel. The carry is stiff while held and bouncy once let go.
const FEEL: Record<Channel, [number, number]> = {
  look: [120, 22],
  focus: [90, 19],
  turn: [260, 30],
  tilt: [260, 20],
  paw: [520, 30],
  ear: [300, 14],
  duck: [700, 38],
  held: [160, 24],
  stir: [70, 14],
  dx: [900, 45],
  dy: [900, 45],
  swing: [140, 9],
};
export const RELEASED: [number, number] = [320, 14];

/** In seconds. Only for the two real impacts: on every poke it would stop meaning anything. */
export const HITSTOP = { boop: 4 / 60, landing: 6 / 60 } as const;

/** The same gravity both ways reads as floating. */
export const FALL = 2.25;

/** By `dt` seconds. Returns whether anything is still moving, so the renderer can stop its frame loop. */
export function stepLive(live: FoxLive, input: FoxInput, dt: number): boolean {
  const { time } = input;
  live.blink = time < Math.max(live.until.blink, live.until.wink) ? 1 : 0;
  // A hitstop holds every spring where it is; it still counts as moving.
  if (time < live.until.stop) return true;
  const targets = foxTargets(input, live);
  // A click's effect that has not run out keeps the loop going by itself.
  let moving = !!input.drag || targets.paw !== 0 || time < Math.max(...Object.values(live.until));
  for (const c of CHANNELS) {
    const [k, d] = (c === "dx" || c === "dy") && !input.drag ? RELEASED : FEEL[c];
    const s = live[c];
    // In the air (above home) and on the way down, gravity bites harder.
    const falling = c === "dy" && !input.drag && s.value < 0 && s.velocity > 0;
    stepSpring(s, targets[c], dt, falling ? k * FALL : k, d);
    if (Math.abs(s.value - targets[c]) > 0.005 || Math.abs(s.velocity) > 0.005) {
      moving = true;
    } else {
      // Close enough: land it exactly, so a still fox draws identical frames.
      s.value = targets[c];
      s.velocity = 0;
    }
  }
  live.flail += dt * 14 * live.held.value;
  return moving;
}

export type FoxZone = "head" | "tail" | "paw" | "body";

/** The part of the fox a point is on, from the head, in fox px, x ahead. */
export function foxZone(p: { x: number; y: number }): FoxZone {
  if (Math.hypot(p.x + 2, p.y - 2) < 10) return "head";
  if (p.x < -26) return "tail";
  if (p.y > 15) return "paw";
  return "body";
}

/**
 * `p` is relative to the head, in fox px, x ahead; `time` in seconds. Returns a scripted gesture only when the fox
 * has earned one (four quick pokes: a backflip). `facing` is 1 for right, -1 for left.
 */
export function foxPoke(
  live: FoxLive,
  p: { x: number; y: number },
  time: number,
  fox: { asleep: boolean; hider: boolean; facing: number },
): FoxAction | null {
  if (fox.hider) {
    live.until.duck = time + 1.2;
    live.duck.velocity += 260;
    return null;
  }
  if (fox.asleep) {
    // More pokes only keep it stirring longer.
    live.until.stir = Math.min(time + 2.5, Math.max(live.until.stir, time) + 1.2);
    live.ear.velocity -= 70;
    live.swing.velocity += 40;
    return null;
  }
  switch (foxZone(p)) {
    case "head":
      live.until.stop = time + HITSTOP.boop;
      live.tilt.velocity -= 240;
      live.ear.velocity -= 110;
      live.until.blink = live.until.stop + 0.2;
      return null;
    case "tail":
      live.until.back = time + 1.4;
      live.swing.velocity += 320;
      live.dx.velocity += 90 * fox.facing;
      live.dy.velocity -= 70;
      return null;
    case "paw":
      // Offers you the paw, holds it a moment, puts it down.
      live.until.paw = time + 0.6;
      return null;
    case "body": {
      // A hop, and it gets more worked up the faster the pokes come.
      live.excite = Math.max(0, live.excite - (time - live.excitedAt) * 0.8) + 1;
      live.excitedAt = time;
      foxHop(live);
      live.swing.velocity += 60 * (p.x < -12 ? 1 : -1);
      if (live.excite < 3) return null;
      live.excite = 0;
      return "flip";
    }
  }
}

/** One push up; the fall (FALL) brings it back down. Also how a sleeper answers a cheer. */
export function foxHop(live: FoxLive) {
  live.dy.velocity -= 110;
}

/** A throw faster than this, in fox px per second, is a fling. */
export const FLING_SPEED = 650;

/** `vx` in fox px/s. A gentle release springs home; a throw sends it spinning. Returns whether it was a fling. */
export function foxFling(live: FoxLive, vx: number, time: number): boolean {
  if (Math.abs(vx) < FLING_SPEED) return false;
  live.swing.velocity += clamp(-vx * 0.8, -700, 700);
  live.dy.velocity -= 160;
  live.until.blink = time + 0.35;
  return true;
}

/**
 * Each is over in well under a second, and none turns the head. A sleeper only twitches an ear; a hider only
 * blinks.
 */
export function foxFidget(live: FoxLive, time: number, n: number, fox: { asleep: boolean; hider: boolean }) {
  const kind = fox.asleep ? 1 : fox.hider ? 0 : n % 3;
  if (kind === 0) live.until.wink = time + 0.14;
  else if (kind === 1) live.ear.velocity += fox.asleep ? -40 : 60;
  else live.swing.velocity += n % 2 ? 50 : -50;
}

/**
 * Seconds it takes; how far, in fox px, the eyes come up; and how long, in ms, the pointer must have been still
 * (Fox.tsx keeps that clock).
 */
export const LOOK_ROUND = 1.6;
export const PEEK_RISE = 6;
export const STILL_MS = 8000;

/**
 * Once per fox: returns false, and does nothing, when this one has looked already. It stays up watching until
 * something moves (`foxStartle`).
 */
export function foxLookRound(live: FoxLive, time: number): boolean {
  if (live.lookedRound) return false;
  live.lookedRound = live.peeking = true;
  live.until.look = time + LOOK_ROUND;
  return true;
}

/** Returns whether it was peeking. */
export function foxStartle(live: FoxLive, time: number): boolean {
  if (!live.peeking) return false;
  live.peeking = false;
  live.until.look = 0;
  live.until.duck = time + 0.6;
  return true;
}

/** The scripted pose with the live layer laid over it. */
export function composePose(pose: FoxPose, live: FoxLive): FoxPose {
  const held = live.held.value;
  // A sleeping fox stays asleep, even in your hand: poked, it only lifts its chin (`stir`).
  const asleep = pose.curl > 0.5;
  const attend = asleep ? 0 : live.look.value * live.focus.value;
  const turn = pose.turn + (live.turn.value - pose.turn) * attend;
  return {
    ...pose,
    x: pose.x + live.dx.value,
    y: pose.y + live.duck.value + live.dy.value,
    turn,
    tilt: pose.tilt + live.tilt.value * attend - 10 * live.stir.value,
    paw: Math.max(pose.paw, live.paw.value * live.focus.value),
    ear: pose.ear + live.ear.value * (asleep ? 1 : live.look.value),
    curl: asleep ? pose.curl : pose.curl * (1 - held),
    blink: Math.max(pose.blink, live.blink),
    stride: asleep ? pose.stride : Math.max(pose.stride, held * 0.9),
    phase: pose.phase + live.flail,
    tail: pose.tail + live.swing.value,
    spin: pose.spin + live.swing.value * 0.35,
  };
}
