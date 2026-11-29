/**
 * The working-state pulse (PRD §9.8 rule 1), tier decided once in
 * `statusLine()`: interactive + colourful redraws a spinner in place, with the
 * cursor hidden and ALWAYS restored: including on a ^C mid-spin, via
 * `term/cursor.ts`. Everything else prints the label once, then a line per
 * `done`/`fail` (§9.8 rule 2). All I/O and time injectable.
 */

import type { Capabilities } from "./capabilities.ts";
import { claimCursor, releaseOnInterrupt } from "./cursor.ts";
import { ASCII_FRAMES, ERASE_LINE, FRAMES, liveTier, MOTION } from "./motion.ts";
import { asciify, paint, symbol, truncate, visibleWidth } from "./render.ts";
import { defaultStreams } from "./streams.ts";

/** Every pulse spinning: a command dying mid-wait must not leave its interval
 * holding the process open. */
const spinning = new Set<StatusLine>();

/** Stops every pulse still drawing, erasing its line without a verdict. */
export function stopActivePulses(): void {
  for (const line of [...spinning]) line.stop();
}

/** Whatever the runtime's setInterval returns (Bun's Timer, Node's Timeout). */
type IntervalHandle = ReturnType<typeof setInterval>;

export interface StatusLineDeps {
  write?: (s: string) => void;
  now?: () => number;
  setIntervalImpl?: (fn: () => void, ms: number) => IntervalHandle;
  clearIntervalImpl?: (t: IntervalHandle) => void;
  /** The caller's `motion()` answer: `caps` cannot see `--no-anim`, so without
   * this a TTY still spun under it. Defaults to allowed. */
  motion?: boolean;
}

export interface StatusLine {
  /** Swap the label without restarting the clock. */
  update(label: string): void;
  /** Resolve the line: `✓ text` (or `✗` on fail), then a newline. */
  done(text: string): void;
  fail(text: string): void;
  /** Erase the line and stop without printing a verdict. */
  stop(): void;
}

export function statusLine(
  caps: Capabilities,
  label: string,
  deps: StatusLineDeps = {},
): StatusLine {
  const write = deps.write ?? defaultStreams().err;
  const now = deps.now ?? Date.now;
  // bun-types disagree on setInterval's return vs clearInterval's parameter.
  const setIntervalImpl =
    deps.setIntervalImpl ??
    ((fn: () => void, ms: number) => setInterval(fn, ms) as IntervalHandle);
  const clearIntervalImpl =
    deps.clearIntervalImpl ?? (clearInterval as (t: IntervalHandle) => void);

  // stderr redraws, so stderr must be the TTY; `--no-anim` is `deps.motion`.
  const tier = liveTier(caps);
  const live = deps.motion !== false && tier === "live";
  const silent = tier === "silent";
  let current = label;
  let stopped = false;

  if (!live) {
    if (!silent) write(`${label} …\n`);
    return {
      update(next) {
        current = next;
      },
      done(text) {
        if (!silent) write(`${symbol(caps, "ok")} ${text}\n`);
      },
      fail(text) {
        if (!silent) write(`${symbol(caps, "fail")} ${text}\n`);
      },
      stop() {},
    };
  }

  const frames = caps.unicode ? FRAMES : ASCII_FRAMES;
  const startedAt = now();
  let tick = 0;

  const draw = (): void => {
    const frame = frames[tick % frames.length]!;
    const elapsedSec = Math.floor((now() - startedAt) / 1000);
    const suffix = elapsedSec >= 1 ? paint(caps, `  ${elapsedSec}s`, "dim") : "";
    // Clamped: ERASE_LINE clears only the cursor's row, so a wrapped label
    // piled stale rows up at 12/sec.
    const room = caps.columns - visibleWidth(frame) - 1 - visibleWidth(suffix) - 1;
    write(
      `${ERASE_LINE}${paint(caps, frame, "accent")} ${truncate(current, Math.max(8, room), asciify(caps, "…"))}${suffix}`,
    );
    tick++;
  };

  // A claim: if this pulse never reaches `finish`, cursor.ts still restores.
  const showCursor = claimCursor(write);
  draw();
  const timer = setIntervalImpl(draw, MOTION.spinnerFrameMs);
  const forgetInterrupt = releaseOnInterrupt(() => clearIntervalImpl(timer));

  const finish = (text: string | null): void => {
    if (stopped) return;
    stopped = true;
    spinning.delete(line);
    clearIntervalImpl(timer);
    forgetInterrupt();
    write(ERASE_LINE);
    if (text !== null) write(`${text}\n`);
    showCursor();
  };

  const line: StatusLine = {
    update(next) {
      current = next;
      if (!stopped) draw();
    },
    done(text) {
      finish(`${paint(caps, symbol(caps, "ok"), "ok")} ${text}`);
    },
    fail(text) {
      finish(`${paint(caps, symbol(caps, "fail"), "error")} ${text}`);
    },
    stop() {
      finish(null);
    },
  };
  spinning.add(line);
  return line;
}
