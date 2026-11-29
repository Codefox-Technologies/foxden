/** The house progress bar (plan §4, M2 + M3): one live line for a wait the CLI can sometimes measure: a
 * `compose pull`'s bytes, a health gate's attempts, a backup of unknown size. `meter.ts` in motion under
 * `statusLine`'s conventions: stderr by default, cursor hidden through `claimCursor` (so a ^C mid-pull gets it back).
 *  - Determinate (`total` known): the meter fills with an eased head (half the remaining distance per frame), plus
 *    `n/m`, a rate after three seconds of history, then an ETA. Redraws at `MOTION.barFrameMs` and ONLY when the line
 *    differs: repainting unchanged cells at 12 fps over SSH stutters.
 *  - Indeterminate: three lit cells sweeping the track and back.
 *  - Non-live (pipe, `--json`, `--quiet`, no colour, stderr not a terminal, or `motion()` said no): the label once,
 *    one line per 25% step crossed, then the verdict. No cursor byte is written on this rung.
 * `--no-anim` arrives as `allowMotion`; this file reads neither argv nor env. */

import type { Capabilities } from "./capabilities.ts";
import { claimCursor, releaseOnInterrupt } from "./cursor.ts";
import { formatBytes, formatEta } from "./format.ts";
import { fitMeterWidth, meter, METER_WIDTH } from "./meter.ts";
import { ERASE_LINE, liveTier, MOTION } from "./motion.ts";
import { asciify, paint, symbol, truncate, visibleWidth } from "./render.ts";
import { defaultStreams } from "./streams.ts";

/** Fraction of the remaining distance the head closes each frame. */
const EASE = 0.5;
/** Cells lit in the indeterminate sweep. */
const SWEEP_CELLS = 3;
/** History a rate needs: anything shorter is a guess dressed as a number. */
const RATE_WINDOW_MS = 3000;

/** Every bar still drawing, as `live.ts` keeps its set: a command that throws must not leave an interval holding the process open. */
const drawing = new Set<ProgressBar>();

/** Stops every bar still drawing, erasing its line without a verdict. */
export function stopActiveBars(): void {
  for (const bar of [...drawing]) bar.stop();
}

type IntervalHandle = ReturnType<typeof setInterval>;

export interface BarOptions {
  /** Known size: determinate. Omit for a sweep until `update` supplies one. */
  total?: number;
  /** How `n/m` and the rate read: bytes as `1.2 GB` / `12 MB/s`, else raw. */
  unit?: "bytes" | "count";
  /** The caller's `motion(caps, argv, env)`. Default true. */
  allowMotion?: boolean;
}

export interface BarDeps {
  write?: (s: string) => void;
  now?: () => number;
  setIntervalImpl?: (fn: () => void, ms: number) => IntervalHandle;
  clearIntervalImpl?: (t: IntervalHandle) => void;
}

export interface ProgressBar {
  update(progress: { done: number; total?: number; label?: string }): void;
  /** Resolve the line: `✓ text` (or `✗` on fail), then a newline. */
  done(text: string): void;
  fail(text: string): void;
  /** Erase the line and stop without printing a verdict. */
  stop(): void;
}

export function progressBar(
  caps: Capabilities,
  label: string,
  opts: BarOptions = {},
  deps: BarDeps = {},
): ProgressBar {
  const write = deps.write ?? defaultStreams().err;
  const now = deps.now ?? Date.now;
  const setIntervalImpl =
    deps.setIntervalImpl ??
    ((fn: () => void, ms: number) => setInterval(fn, ms) as IntervalHandle);
  const clearIntervalImpl =
    deps.clearIntervalImpl ?? (clearInterval as (t: IntervalHandle) => void);
  const unit = opts.unit ?? "count";
  const fmt = (n: number): string => (unit === "bytes" ? formatBytes(n) : String(Math.round(n)));

  // The one rung predicate (`motion.ts`); `--no-anim` is `allowMotion`.
  const tier = liveTier(caps);
  const live = (opts.allowMotion ?? true) && tier === "live";
  const silent = tier === "silent";

  let current = label;
  let total = opts.total;
  let done = 0;
  let stopped = false;

  const verdict = (kind: "ok" | "fail", text: string): string =>
    `${paint(caps, symbol(caps, kind), kind === "ok" ? "ok" : "error")} ${text}`;

  if (!live) {
    // One line per 25% step crossed, never a redraw. `lastStep` is the
    // highest already printed, so a jump across two prints one line.
    let lastStep = 0;
    if (!silent) write(asciify(caps, `${current} …\n`));
    return {
      update(p) {
        done = p.done;
        if (p.total !== undefined) total = p.total;
        if (p.label !== undefined) current = p.label;
        if (silent || total === undefined || total <= 0) return;
        const step = Math.min(4, Math.floor((done / total) * 4));
        if (step > lastStep) {
          lastStep = step;
          write(`  ${step * 25}%  ${fmt(done)} / ${fmt(total)}\n`);
        }
      },
      done(text) {
        if (!silent) write(`${verdict("ok", text)}\n`);
      },
      fail(text) {
        if (!silent) write(`${verdict("fail", text)}\n`);
      },
      stop() {},
    };
  }

  const startedAt = now();
  /** The head as drawn: chases `done / total`. */
  let shown = 0;
  /** `[time, done]` observations inside the rate window, oldest first. */
  const samples: Array<[number, number]> = [[startedAt, 0]];
  let sweep = 0;
  let sweepDir = 1;
  /** The track as last drawn: the sweep turns at ITS wall. Bounded by `METER_WIDTH`, or the lit run parks against
   * the right edge of a track `fitMeterWidth` had cut shorter (40 columns). */
  let trackWidth = METER_WIDTH;
  let lastFrame = "";

  /** Units per second once the window holds ≥ 3 s and the number moved. */
  const rate = (): number | null => {
    const t = now();
    while (samples.length > 1 && t - samples[1]![0] >= RATE_WINDOW_MS) samples.shift();
    const [t0, d0] = samples[0]!;
    const span = t - t0;
    if (span < RATE_WINDOW_MS || done <= d0) return null;
    return ((done - d0) * 1000) / span;
  };

  const numbers = (): string => {
    if (total === undefined || total <= 0) {
      const elapsedSec = Math.floor((now() - startedAt) / 1000);
      return elapsedSec >= 1 ? paint(caps, `${elapsedSec}s`, "dim") : "";
    }
    const parts = [`${Math.floor(Math.min(1, done / total) * 100)}%`, `${fmt(done)} / ${fmt(total)}`];
    const r = rate();
    if (r !== null) {
      parts.push(paint(caps, `${fmt(r)}/s`, "dim"));
      parts.push(paint(caps, `eta ${formatEta((total - done) / r)}`, "dim"));
    }
    return parts.join("  ");
  };

  const track = (width: number): string => {
    if (total !== undefined && total > 0) return meter(caps, shown, "accent", width);
    // A lit run on a dim track, in the meter's own glyphs.
    const lit = caps.unicode ? "█" : "#";
    const dark = caps.unicode ? "░" : "-";
    trackWidth = width;
    const pos = Math.max(0, Math.min(sweep, width - SWEEP_CELLS));
    const before = dark.repeat(pos);
    const after = dark.repeat(width - pos - SWEEP_CELLS);
    return (
      (before ? paint(caps, before, "dim") : "") +
      paint(caps, lit.repeat(SWEEP_CELLS), "accent") +
      (after ? paint(caps, after, "dim") : "")
    );
  };

  const compose = (): string => {
    const nums = numbers();
    const numsWidth = visibleWidth(nums);
    // Label and numbers are the information; the meter is only the shape. The label is cut only to stop wrapping
    // (`statusLine`'s floor of 8) and the meter takes what is left or drops out (`fitMeterWidth` → 0). One trailing
    // cell stays free: a line exactly the terminal's width wraps its cursor on some emulators.
    const labelMax = Math.max(8, caps.columns - 1 - (nums ? numsWidth + 2 : 0));
    const text = truncate(asciify(caps, current), labelMax, asciify(caps, "…"));
    const fixed = visibleWidth(text) + 2 + (nums ? numsWidth + 2 : 0) + 1;
    const width = fitMeterWidth(caps, fixed);
    const tail = nums ? `  ${nums}` : "";
    return width === 0 ? `${text}${tail}` : `${text}  ${track(width)}${tail}`;
  };

  const step = (): void => {
    if (total !== undefined && total > 0) {
      const target = Math.max(0, Math.min(1, done / total));
      const gap = target - shown;
      // Snap inside one partial cell, or the head creeps forever toward a value it never reaches.
      shown = Math.abs(gap) < 1 / (METER_WIDTH * 8) ? target : shown + gap * EASE;
    } else {
      const last = Math.max(0, trackWidth - SWEEP_CELLS);
      // The track may have shrunk since the last step (elapsed seconds appearing): step from the wall, or the run turns twice and dwells.
      sweep = Math.min(sweep, last) + sweepDir;
      if (sweep >= last || sweep <= 0) sweepDir = -sweepDir;
      sweep = Math.max(0, Math.min(last, sweep));
    }
  };

  const draw = (): void => {
    const frame = compose();
    if (frame === lastFrame) return;
    lastFrame = frame;
    write(`${ERASE_LINE}${frame}`);
  };

  const tick = (): void => {
    step();
    draw();
  };

  const showCursor = claimCursor(write);
  draw();
  const timer = setIntervalImpl(tick, MOTION.barFrameMs);
  const forgetInterrupt = releaseOnInterrupt(() => clearIntervalImpl(timer));

  const finish = (text: string | null): void => {
    if (stopped) return;
    stopped = true;
    drawing.delete(bar);
    clearIntervalImpl(timer);
    forgetInterrupt();
    write(ERASE_LINE);
    if (text !== null) write(`${text}\n`);
    showCursor();
  };

  const bar: ProgressBar = {
    update(p) {
      if (stopped) return;
      done = p.done;
      if (p.total !== undefined) total = p.total;
      if (p.label !== undefined) current = p.label;
      samples.push([now(), done]);
      // Numbers change now; the head glides over the next frames.
      draw();
    },
    done(text) {
      finish(verdict("ok", text));
    },
    fail(text) {
      finish(verdict("fail", text));
    },
    stop() {
      finish(null);
    },
  };
  drawing.add(bar);
  return bar;
}
