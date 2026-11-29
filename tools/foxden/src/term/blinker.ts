/** The ambient idle: the fox blinks and glances around while the launcher waits for you to choose.
 * Why it is safe to paint over a prompt someone else is drawing:
 *  - Absolute rows, never relative moves: every repaint is `save cursor → jump to an absolute row → write → restore`,
 *    so clack never sees the cursor move (the launcher clears before the banner, so the mark's row is known).
 *  - Only the lines that change: frames are diffed against the open one at start.
 *  - One frame per tick, synchronously: JS is single-threaded and clack renders its block in one write.
 * `stop()` is mandatory before anything else takes the screen: it cancels the pending timer and restores the open
 * frame. Motion rules (§9.8) are the caller's: the launcher hands frames only when the fox is on, animation is
 * allowed, and the terminal is tall enough. */

import { MOTION } from "./motion.ts";
import { defaultStreams } from "./streams.ts";

type TimeoutHandle = ReturnType<typeof setTimeout>;

// The rhythm's durations are `MOTION`'s (blinkGap*, blinkShut, blinkDoubleGap, glanceHold, twitchHold); only the odds live here.
const DOUBLE_CHANCE = 0.28; // people often blink twice; sometimes so does the fox
const GLANCE_CHANCE = 0.35; // when glance frames were supplied
const GLANCE_BLINK_CHANCE = 0.45; // eyes coming back to centre often blink
const TWITCH_CHANCE = 0.22; // when ear frames were supplied

const SAVE_CURSOR = "\x1b7";
const RESTORE_CURSOR = "\x1b8";

/** Line indices where any of `frames` disagrees with `open`: derived, so it survives the mark being regenerated at
 * another size. Shared with `fox/state.ts`, whose frame sets repaint on the same rule. */
export function changedLines(
  open: readonly string[],
  frames: readonly (readonly string[])[],
): number[] {
  return open
    .map((line, i) => (frames.every((frame) => frame[i] === line) ? -1 : i))
    .filter((i) => i >= 0);
}

/** Paint `lines` of `frame` at absolute terminal rows (`row` is 1-based): save cursor → jump → write → restore, in one write. */
export function paintLines(
  write: (s: string) => void,
  row: number,
  lines: readonly number[],
  frame: readonly string[],
): void {
  let out = SAVE_CURSOR;
  for (const i of lines) out += `\x1b[${row + i};1H${frame[i]!}`;
  write(out + RESTORE_CURSOR);
}

export interface BlinkerDeps {
  write?: (s: string) => void;
  setTimeoutImpl?: (fn: () => void, ms: number) => TimeoutHandle;
  clearTimeoutImpl?: (h: TimeoutHandle) => void;
  /** Injected in tests to make the rhythm deterministic. */
  random?: () => number;
}

export interface Blinker {
  /** Cancel the schedule and restore the open frame. Safe to call twice. */
  stop(): void;
}

export interface BlinkerOptions {
  /** The mark as drawn on screen, eyes open and centred. */
  open: string;
  /** The same mark, eyes shut: identical geometry. */
  shut: string;
  /** Optional alternate eye positions (looking left/right), same geometry. Omit and the fox only blinks. */
  glances?: readonly string[];
  /** Optional ear positions. The cheapest sign of life: two rows and no eye contact, so it reads as idle attention. */
  twitches?: readonly string[];
  /** 1-based absolute terminal row of the mark's first line. */
  row: number;
}

/** A no-op blinker, for every path where motion is not allowed. */
const IDLE: Blinker = { stop() {} };

export function startBlinking(opts: BlinkerOptions, deps: BlinkerDeps = {}): Blinker {
  const write = deps.write ?? defaultStreams().out;
  const setTimeoutImpl =
    deps.setTimeoutImpl ?? ((fn: () => void, ms: number) => setTimeout(fn, ms) as TimeoutHandle);
  const clearTimeoutImpl = deps.clearTimeoutImpl ?? ((h: TimeoutHandle) => clearTimeout(h));
  const random = deps.random ?? Math.random;

  const openLines = opts.open.split("\n");
  const split = (frames: readonly string[]) =>
    frames
      .map((frame) => frame.split("\n"))
      .filter((frame) => frame.length === openLines.length);
  const shutFrames = split([opts.shut]);
  const glanceFrames = split(opts.glances ?? []);
  const twitchFrames = split(opts.twitches ?? []);
  const alternates = [...shutFrames, ...glanceFrames, ...twitchFrames];
  if (opts.row < 1 || shutFrames.length === 0) return IDLE;

  const shutLines = shutFrames[0]!;

  // The eyes are wherever any frame disagrees with the open one.
  const dirty = changedLines(openLines, alternates);
  if (dirty.length === 0) return IDLE;

  const paint = (frame: string[]): void => paintLines(write, opts.row, dirty, frame);

  let timer: TimeoutHandle | null = null;
  let showingOpen = true;
  let stopped = false;

  const show = (frame: string[]): void => {
    paint(frame);
    showingOpen = frame === openLines;
  };

  const after = (ms: number, fn: () => void): void => {
    timer = setTimeoutImpl(() => {
      if (!stopped) fn();
    }, ms);
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    after(MOTION.blinkGapMinMs + random() * (MOTION.blinkGapMaxMs - MOTION.blinkGapMinMs), gesture);
  };

  function blink(mayDouble: boolean): void {
    show(shutLines);
    after(MOTION.blinkShutMs, () => {
      show(openLines);
      if (mayDouble && random() < DOUBLE_CHANCE) after(MOTION.blinkDoubleGapMs, () => blink(false));
      else scheduleNext();
    });
  }

  const pick = (frames: string[][]): string[] =>
    frames[Math.min(frames.length - 1, Math.floor(random() * frames.length))]!;

  /** Look one way, hold, come back: often blinking on the way back, so the return reads as deliberate. */
  function glance(): void {
    show(pick(glanceFrames));
    after(MOTION.glanceHoldMs, () => {
      if (random() < GLANCE_BLINK_CHANCE) blink(false);
      else {
        show(openLines);
        scheduleNext();
      }
    });
  }

  /** One ear, up and down. No eye frame changes, so it never competes with a blink being read. */
  function twitch(): void {
    show(pick(twitchFrames));
    after(MOTION.twitchHoldMs, () => {
      show(openLines);
      scheduleNext();
    });
  }

  function gesture(): void {
    const roll = random();
    if (twitchFrames.length > 0 && roll < TWITCH_CHANCE) twitch();
    else if (glanceFrames.length > 0 && roll < TWITCH_CHANCE + GLANCE_CHANCE) glance();
    else blink(true);
  }

  scheduleNext();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearTimeoutImpl(timer);
      if (!showingOpen) show(openLines);
    },
  };
}
