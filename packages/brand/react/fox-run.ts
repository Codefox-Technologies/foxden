import type { SafeStorage } from "./storage";
import { FOX_MESSAGES } from "./messages/fox.ts";

/**
 * The fox's run: the hidden one. Type "fox" anywhere in the suite, in any
 * case (or the Konami code, for the people who try that first), and the fox
 * backflips into a runner across a codebase (FoxRun.tsx, mounted by
 * SuiteKeys). You take a client from intake to production
 * through the five phases of Protocol, jumping bugs and vendor lock-in,
 * ducking the 3am page, and collecting passing checks. The score is your
 * Production Readiness, and the best one is remembered per browser, per
 * product, like the tricks (fox-game.ts).
 *
 * Pure, with the storage passed in and the randomness seeded, so
 * tests/fox-run.test.mjs drives whole runs without a DOM, including a bot
 * that proves every pattern the spawner can make is clearable. FoxRun.tsx
 * only feeds it keys and draws what it says.
 *
 * Units are logical px on a 720 x 200 strip and seconds. Heights are above
 * the ground line, x is from the strip's left edge; the fox stays at FOX_X
 * and the world moves.
 */

// The ways in, as KeyboardEvent `key` values with letters lowered. "fox" is
// the one to tell people; the Konami code is for whoever tries it anyway.
export const FOX_CODE = ["f", "o", "x"] as const;
export const KONAMI = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"] as const;
const CODES: readonly (readonly string[])[] = [FOX_CODE, KONAMI];
const LONGEST = Math.max(...CODES.map((code) => code.length));

/** The code as a person types it, for the one hint the fox ever gives. */
export const secretLabel = () => FOX_CODE.join("");

/**
 * The keys heard so far and whether they just finished a code. Case is
 * ignored and so are spaces, so "fox", "FOX", "f o x" and "play fox" all
 * open it; the last few keys are kept, so ↑ ↑ ↑ ↓ ↓ … still counts.
 */
export function hearKey(heard: readonly string[], key: string): { heard: string[]; open: boolean } {
  if (key === " ") return { heard: [...heard], open: false };
  const next = [...heard, key.length === 1 ? key.toLowerCase() : key].slice(-LONGEST);
  const done = CODES.some((code) => code.length <= next.length && code.every((k, i) => next[next.length - code.length + i] === k));
  return done ? { heard: [], open: true } : { heard: next, open: false };
}

/**
 * Night, in local hours: a run opened from 19:00 until 06:00 runs under a
 * night sky with Vulpecula, the little fox, in it (FoxRun.tsx's drawSky)
 * instead of the scrolling code. Read once, when the run opens.
 */
export const NIGHT = { from: 19, until: 6 } as const;
export function isNight(at: Date): boolean {
  const hour = at.getHours();
  return hour >= NIGHT.from || hour < NIGHT.until;
}

export const WIDTH = 720;
/** Width is what fairness rides on (how far ahead you can see); the height
 *  above the fox is sky, there so the dialog can fill a screen. */
export const HEIGHT = 260;
/** The ground line, from the top of the strip. */
export const GROUND = HEIGHT - 34;
/** The fox's drawing starts here, 72 px wide. */
export const FOX_X = 48;

/** What the fox collides with: its body and head, not the tail (a tail
 *  clipping a bug should never end a run). The tops are the drawing's own:
 *  its ear tips standing, and its ears pinned back in FoxRun.tsx's crouch. */
export const FOX_BOX = { left: FOX_X + 26, right: FOX_X + 64, stand: 34, duck: 25 } as const;

export const GRAVITY = 2400;
/** Falls harder than it rises: the same gravity both ways reads as floating
 *  (fox-interact.ts' FALL, for the same reason). */
export const FALL = 1.7;
export const JUMP_SPEED = 760;
/** Let go of jump while rising faster than this and the rise is cut to it:
 *  a tap is a hop, a hold is a leap. */
export const HOP_SPEED = 420;
/** A jump pressed this long before landing still happens on landing. */
export const JUMP_BUFFER = 0.12;
/** Ducking in the air drops you this many times faster. Only a duck pressed
 *  in the air dives: one still held from the ground (keys rolling over from
 *  a duck into a jump) would otherwise cut the jump short. */
export const DIVE = 3;

export const START_SPEED = 380;
export const MAX_SPEED = 900;
/** px/s gained every second: flat out after 69 s. */
export const ACCEL = 7.5;

export const CHECK_POINTS = 25;
export const MAX_STREAK = 5;
/** Invulnerable this long after the Probe shield takes a hit. */
export const MERCY = 0.6;

/** Protocol's five phases, then what it was all for.
 *  The names are the English of messages.fox.phases, which FoxRun.tsx draws. */
export const PHASES: readonly { at: number; name: string }[] = [0, 300, 800, 1600, 2800, 4200].map((at, i) => ({ at, name: FOX_MESSAGES.phases[i] ?? "" }));

export type Hazard = "bug" | "swarm" | "lock" | "page";
export type Pickup = "check" | "probe";
export type ThingKind = Hazard | Pickup;

/** Bottom and height above the ground, left edge and width in strip px.
 *  `done` once it can no longer touch the fox; `taken` (collected, or broken
 *  on the shield) and it leaves the world at the end of the step. */
export type Thing = { kind: ThingKind; x: number; y: number; w: number; h: number; done: boolean; taken?: boolean };

const SIZE: Record<ThingKind, { w: number; h: number; y: number }> = {
  bug: { w: 20, h: 13, y: 0 },
  swarm: { w: 46, h: 13, y: 0 },
  lock: { w: 22, h: 30, y: 0 },
  // Flies at head height: over a crouched fox, into a standing one's ears.
  page: { w: 26, h: 16, y: 27 },
  check: { w: 18, h: 18, y: 14 },
  probe: { w: 22, h: 22, y: 52 },
};

/** Which hazards a phase can throw at you: they arrive one phase at a time. */
const HAZARDS: readonly (readonly Hazard[])[] = [["bug"], ["bug", "swarm"], ["bug", "swarm", "lock"], ["bug", "swarm", "lock", "page"]];

/** What ended the run, as the card says it: the English of messages.fox.causes. */
export const CAUSE: Record<Hazard, string> = FOX_MESSAGES.causes;

export type RunEvent = "jump" | "land" | "check" | "miss" | "probe" | "shield" | "phase" | "best" | "over";

export type RunState = {
  mode: "running" | "over";
  /** Seconds since the start. */
  time: number;
  speed: number;
  distance: number;
  /** Points from checks, on top of distance. */
  bonus: number;
  score: number;
  phase: number;
  fox: { y: number; vy: number; grounded: boolean; ducking: boolean; diving: boolean; wasJump: boolean; wasDuck: boolean; buffered: number };
  things: Thing[];
  /** px of world still to pass before the next hazard. */
  gap: number;
  streak: number;
  shield: boolean;
  /** Clock time until which a broken shield keeps you safe. */
  mercy: number;
  /** The best score before this run; `beaten` once the run passes it. */
  best: number;
  beaten: boolean;
  cause: Hazard | null;
  /** What happened during the last step, for the renderer's effects. */
  events: RunEvent[];
  rng: number;
};

export type RunInput = { jump: boolean; duck: boolean };

// mulberry32: small, fast, and the same run for the same seed everywhere.
function random(state: RunState): number {
  let t = (state.rng = (state.rng + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function runStart(seed: number, best = 0): RunState {
  return {
    mode: "running",
    time: 0,
    speed: START_SPEED,
    distance: 0,
    bonus: 0,
    score: 0,
    phase: 0,
    fox: { y: 0, vy: 0, grounded: true, ducking: false, diving: false, wasJump: false, wasDuck: false, buffered: -1 },
    things: [],
    // A clear run-up before the first bug.
    gap: 520,
    streak: 0,
    shield: false,
    mercy: 0,
    best,
    beaten: false,
    cause: null,
    events: [],
    rng: seed | 0,
  };
}

export const phaseAt = (score: number) => PHASES.reduce((at, p, i) => (score >= p.at ? i : at), 0);

/**
 * The room a hazard needs after the one before it, in px: enough to land a
 * full jump and take off again at this speed, plus a random stretch that
 * tightens phase by phase.
 */
export function gapAfter(speed: number, phase: number, roll: number): number {
  return speed * 0.62 + 70 + roll * speed * (0.9 - 0.08 * Math.min(phase, 5));
}

function thing(kind: ThingKind, x: number, y = SIZE[kind].y): Thing {
  return { kind, x, y, w: SIZE[kind].w, h: SIZE[kind].h, done: false };
}

/** The next hazard, and the checks (or the odd Probe) in the gap after it. */
function spawn(state: RunState) {
  const hazards = HAZARDS[Math.min(state.phase, HAZARDS.length - 1)]!;
  const kind = hazards[Math.floor(random(state) * hazards.length)]!;
  const x = WIDTH + 20;
  const hazard = thing(kind, x);
  state.things.push(hazard);
  const gap = gapAfter(state.speed, state.phase, random(state));
  state.gap = hazard.w + gap;
  // What sits in the gap starts well clear of both hazards.
  const from = x + hazard.w + state.speed * 0.3;
  const room = gap - state.speed * 0.6;
  if (room < 60) return;
  if (state.phase >= 2 && !state.shield && !state.things.some((t) => t.kind === "probe") && random(state) < 0.07) {
    state.things.push(thing("probe", from + room / 2));
  } else if (random(state) < 0.6) {
    // A trail of one to three checks, on the ground or up where a jump goes.
    const count = 1 + Math.floor(random(state) * 3);
    const y = random(state) < 0.5 ? SIZE.check.y : 58;
    for (let i = 0; i < count && i * 34 < room; i++) state.things.push(thing("check", from + i * 34, y));
  }
}

const overlaps = (a: { l: number; r: number; b: number; t: number }, b: { l: number; r: number; b: number; t: number }) =>
  a.l < b.r && a.r > b.l && a.b < b.t && a.t > b.b;

/** The fox's box this instant, in the same terms as a Thing. */
export function foxBox(fox: RunState["fox"]) {
  return { l: FOX_BOX.left, r: FOX_BOX.right, b: fox.y, t: fox.y + (fox.ducking ? FOX_BOX.duck : FOX_BOX.stand) };
}

/** Hazards are 3px smaller than they look, pickups 6px bigger: near misses
 *  count for you, never against you. */
function box(t: Thing) {
  const give = t.kind === "check" || t.kind === "probe" ? 6 : -3;
  return { l: t.x - give, r: t.x + t.w + give, b: t.y - give, t: t.y + t.h + give };
}

/**
 * Remembers `score` when it beats the best, and returns the best either way.
 * An unreadable value (another build's, or a hand edit) reads as none.
 */
export const BEST_KEY = "fx-fox:run-best";
export function readBest(store: SafeStorage): number {
  const n = Number(store.get(BEST_KEY));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
export function saveBest(store: SafeStorage, score: number): number {
  const best = readBest(store);
  if (score <= best) return best;
  store.set(BEST_KEY, String(Math.floor(score)));
  return Math.floor(score);
}

const STEP = 1 / 240;

/**
 * A jump press, heard between frames. `RunInput.jump` is what is held when a
 * step runs, so a tap shorter than a frame would come and go unseen; the
 * renderer calls this on the press itself, and the next step jumps (or
 * buffers it) whether or not the key is still down.
 */
export function pressJump(state: RunState): void {
  state.fox.buffered = state.time;
}

/**
 * Advances the run by `dt` seconds (substepped, so a slow frame cannot carry
 * the fox through a bug). `events` holds only what happened during this call.
 */
export function runStep(state: RunState, input: RunInput, dt: number): void {
  state.events = [];
  const steps = Math.max(1, Math.ceil(dt / STEP));
  for (let i = 0; i < steps && state.mode === "running"; i++) tick(state, input, dt / steps);
}

function tick(state: RunState, input: RunInput, dt: number) {
  const { fox } = state;
  state.time += dt;
  state.speed = Math.min(MAX_SPEED, START_SPEED + ACCEL * state.time);
  const move = state.speed * dt;
  state.distance += move;

  // Jump on the press, or on landing if it was pressed just before.
  const pressed = input.jump && !fox.wasJump;
  fox.wasJump = input.jump;
  if (pressed) fox.buffered = state.time;
  if (fox.grounded && fox.buffered >= 0 && state.time - fox.buffered <= JUMP_BUFFER) {
    fox.vy = JUMP_SPEED;
    fox.grounded = false;
    fox.buffered = -1;
    state.events.push("jump");
  }
  const duckPressed = input.duck && !fox.wasDuck;
  fox.wasDuck = input.duck;
  if (!fox.grounded) {
    if (duckPressed) fox.diving = true;
    if (!input.duck) fox.diving = false;
    if (!input.jump && fox.vy > HOP_SPEED) fox.vy = HOP_SPEED;
    const pull = GRAVITY * (fox.vy < 0 ? FALL : 1) * (fox.diving ? DIVE : 1);
    fox.vy -= pull * dt;
    fox.y += fox.vy * dt;
    if (fox.y <= 0) {
      fox.y = 0;
      fox.vy = 0;
      fox.grounded = true;
      fox.diving = false;
      state.events.push("land");
    }
  }
  fox.ducking = input.duck && fox.grounded;

  state.gap -= move;
  if (state.gap <= 0) spawn(state);

  const me = foxBox(fox);
  for (const t of state.things) {
    t.x -= move;
    if (t.done) continue;
    const hit = overlaps(me, box(t));
    if (t.kind === "check") {
      if (hit) {
        t.done = t.taken = true;
        state.streak = Math.min(MAX_STREAK, state.streak + 1);
        state.bonus += CHECK_POINTS * state.streak;
        state.events.push("check");
      } else if (t.x + t.w < me.l - 6) {
        t.done = true;
        if (state.streak) state.events.push("miss");
        state.streak = 0;
      }
    } else if (t.kind === "probe") {
      if (hit) {
        t.done = t.taken = true;
        state.shield = true;
        state.events.push("probe");
      } else if (t.x + t.w < me.l) t.done = true;
    } else if (hit && state.time >= state.mercy) {
      t.done = true;
      if (state.shield) {
        t.taken = true;
        state.shield = false;
        state.mercy = state.time + MERCY;
        state.events.push("shield");
      } else {
        state.mode = "over";
        state.cause = t.kind;
        state.events.push("over");
      }
    } else if (t.x + t.w < me.l) t.done = true;
  }
  state.things = state.things.filter((t) => !t.taken && t.x + t.w > -40);

  state.score = Math.floor(state.distance / 10) + state.bonus;
  const phase = phaseAt(state.score);
  if (phase > state.phase) {
    state.phase = phase;
    state.events.push("phase");
  }
  if (!state.beaten && state.best > 0 && state.score > state.best) {
    state.beaten = true;
    state.events.push("best");
  }
}
