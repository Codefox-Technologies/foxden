/**
 * The step ladder (plan §4, M4): one block for a wait made of named steps:
 * `statusLine` stacked, one row per step, repainted in place at
 * `MOTION.barFrameMs` only when something changed.
 *  - `✓ reach  2.1s`: settled, dim, with duration; the glyph lands through
 *    `settle.ts`'s bold flash, except the last row (drawn once and final).
 *  - `▸ authenticate  ⠋  1s`: running. `○ who am I`, pending; a skipped one
 *    keeps the glyph and says why.
 *  - Sub-steps sit two cells under their running parent and COLLAPSE on its
 *    settle into `3 sub-steps`; `progress()` draws the house meter in `bar.ts`'s
 *    layout and units (formatters imported, not rewritten).
 * The repaint moves up by the block's own line count, never to an absolute row,
 * so scrollback and the launcher's owned screen behave alike (`screenOwned`
 * says the launcher already holds the cursor). A block is never taller than the
 * terminal: `up(n)` stops at row 1, so N rows on R < N would scroll every
 * frame: so settled rows fold into `✓ 12 done` and pending into `○ 5 more`,
 * keeping the running step in view; `rows` is read once, like `isTTY`.
 * A failed rung ends the climb, drawn final. `stop()` erases the block;
 * `stopActiveLadders()` does that for every live one.
 * Non-live (pipe, `--json`, `--quiet`, no colour, non-TTY stderr, `motion()`
 * said no): one line per start and end, sub-steps indented, progress as the
 * bar's 25% lines. A relabel is silent: a per-poll one (`restart`'s health
 * wait, 3s × 30) would be 30 lines in a CI log. No cursor byte.
 */

import type { Capabilities } from "./capabilities.ts";
import { claimCursor, releaseOnInterrupt } from "./cursor.ts";
import { formatBytes, formatDuration } from "./format.ts";
import { fitMeterWidth, meter } from "./meter.ts";
import { ASCII_FRAMES, cursorUp as up, ERASE_BELOW, ERASE_LINE, FRAMES, liveTier, MOTION } from "./motion.ts";
import { asciify, ellipsis, paint, symbol, truncate, visibleWidth } from "./render.ts";
import { settle } from "./settle.ts";
import { defaultStreams } from "./streams.ts";

/** Every ladder still drawing: cf. `live.ts`'s `spinning`. */
const climbing = new Set<Ladder>();

export function stopActiveLadders(): void {
  for (const l of [...climbing]) l.stop();
}

type IntervalHandle = ReturnType<typeof setInterval>;

export interface LadderStep {
  id: string;
  label: string;
}

export interface LadderProgress {
  done: number;
  total?: number;
  label?: string;
  /** `bar.ts`'s spelling: bytes as `1.2 GB`, counts as they are. */
  unit?: "bytes" | "count";
}

export interface LadderDeps {
  write?: (s: string) => void;
  now?: () => number;
  setIntervalImpl?: (fn: () => void, ms: number) => IntervalHandle;
  clearIntervalImpl?: (t: IntervalHandle) => void;
  allowMotion?: boolean;
  screenOwned?: boolean;
  /** Height the block must fit under; defaults `caps.rows`, then 24. */
  rows?: number;
}

export interface SubHandle {
  done(text?: string): void;
  fail(text: string): void;
}

export interface Ladder {
  start(id: string, label?: string): void;
  /** Relabel without touching the clock (`start` resets it): `attempt 2/6`. */
  update(id: string, label: string): void;
  sub(id: string, label: string): SubHandle;
  progress(id: string, p: LadderProgress): void;
  done(id: string, text?: string): void;
  fail(id: string, text: string): void;
  skip(id: string, why: string): void;
  stop(): void;
}

const noop = (): void => {};
/** A ladder that draws nothing: what a command climbs under `--json`. */
export const MUTE_LADDER: Ladder = { start: noop, update: noop, sub: () => ({ done: noop, fail: noop }), progress: noop, done: noop, fail: noop, skip: noop, stop: noop };

type Settled = "done" | "fail" | "skip";

interface Sub {
  label: string;
  text: string;
  state: "pending" | "running" | Settled;
  /** null until `start`: a fake clock starts at 0, so 0 cannot mean never. */
  startedAt: number | null;
  settledAt: number;
}

interface Step extends Sub {
  id: string;
  subs: Sub[];
  progress?: LadderProgress;
  lastQuarter: number;
}

/** Whether a ladder here takes the live tier, so a caller muting the non-live one
 * agrees. `liveTier` is the predicate; `--no-anim` arrives as `allowMotion`. */
export function ladderIsLive(caps: Capabilities, deps: Pick<LadderDeps, "allowMotion"> = {}): boolean {
  return (deps.allowMotion ?? true) && liveTier(caps) === "live";
}

export function ladder(caps: Capabilities, steps: ReadonlyArray<LadderStep>, deps: LadderDeps = {}): Ladder {
  const write = deps.write ?? defaultStreams().err;
  const now = deps.now ?? Date.now;
  const setIntervalImpl =
    deps.setIntervalImpl ?? ((fn: () => void, ms: number) => setInterval(fn, ms) as IntervalHandle);
  const clearIntervalImpl = deps.clearIntervalImpl ?? (clearInterval as (t: IntervalHandle) => void);
  const live = ladderIsLive(caps, deps);
  const silent = liveTier(caps) === "silent";
  // The cursor ends under the block: one row fewer than the terminal, never under two.
  const budget = Math.max(2, (deps.rows ?? caps.rows ?? 24) - 1);

  const rows: Step[] = steps.map((s) => ({
    id: s.id,
    label: asciify(caps, s.label),
    text: asciify(caps, s.label),
    state: "pending",
    startedAt: null,
    settledAt: 0,
    subs: [],
    lastQuarter: 0,
  }));
  const find = (id: string): Step => {
    const step = rows.find((r) => r.id === id);
    if (!step) throw new Error(`ladder: no step "${id}"`);
    return step;
  };
  const pendingGlyph = caps.unicode ? "○" : "-";
  const currentGlyph = caps.unicode ? "▸" : ">";
  const fmt = (p: LadderProgress, n: number): string =>
    p.unit === "bytes" ? formatBytes(n) : String(Math.round(n));
  const verdict = (kind: "ok" | "fail", text: string): string =>
    `${paint(caps, symbol(caps, kind), kind === "ok" ? "ok" : "error")} ${text}`;

  const settleSub = (sub: Sub, state: Settled, text: string | undefined): void => {
    if (sub.state !== "running") return;
    sub.state = state;
    sub.text = asciify(caps, text ?? sub.label);
    sub.settledAt = now();
  };

  if (!live) {
    // One line per event, never a redraw. `--json` / `--quiet`: nothing.
    const say = (s: string): void => {
      if (!silent) write(`${s}\n`);
    };
    return {
      start(id, label) {
        const step = find(id);
        if (label !== undefined) step.label = step.text = asciify(caps, label);
        step.state = "running";
        say(`${step.label} ${ellipsis(caps)}`);
      },
      update(id, label) {
        // Silent: a relabel is not an event; the label still shows on the verdict line.
        const step = find(id);
        step.label = step.text = asciify(caps, label);
      },
      sub(id, label) {
        find(id);
        const sub: Sub = { label: asciify(caps, label), text: "", state: "running", startedAt: null, settledAt: 0 };
        say(`  ${sub.label} ${ellipsis(caps)}`);
        return {
          done: (text) => {
            if (sub.state !== "running") return;
            settleSub(sub, "done", text);
            say(`  ${verdict("ok", sub.text)}`);
          },
          fail: (text) => {
            if (sub.state !== "running") return;
            settleSub(sub, "fail", text);
            say(`  ${verdict("fail", sub.text)}`);
          },
        };
      },
      progress(id, p) {
        // The bar's 25% lines.
        const step = find(id);
        if (p.total === undefined || p.total <= 0) return;
        const quarter = Math.min(4, Math.floor((p.done / p.total) * 4));
        if (quarter > step.lastQuarter) {
          step.lastQuarter = quarter;
          say(`  ${quarter * 25}%  ${fmt(p, p.done)} / ${fmt(p, p.total)}`);
        }
      },
      done(id, text) {
        const step = find(id);
        step.state = "done";
        say(verdict("ok", asciify(caps, text ?? step.label)));
      },
      fail(id, text) {
        const step = find(id);
        step.state = "fail";
        say(verdict("fail", asciify(caps, text)));
      },
      skip(id, why) {
        const step = find(id);
        step.state = "skip";
        say(`${pendingGlyph} ${step.label}  ${asciify(caps, why)}`);
      },
      stop() {},
    };
  }

  const frames = caps.unicode ? FRAMES : ASCII_FRAMES;
  const width = caps.columns - 1;
  let tick = 0;
  let drawn = 0;
  let lastBlock: string | null = null;
  let finished = false;

  const spinner = (): string => paint(caps, frames[tick % frames.length]!, "accent");
  const elapsed = (since: number): string => {
    const sec = Math.floor((now() - since) / 1000);
    return sec >= 1 ? paint(caps, `  ${sec}s`, "dim") : "";
  };
  const dim = (s: string): string => paint(caps, s, "dim");

  /** Bold inside the flash window, final after; always final once over. */
  const settledRow = (row: Sub, tail: string, final: boolean): string => {
    // Settled without starting (`done` from pending) has no duration.
    const duration = row.startedAt !== null ? dim(`  ${formatDuration(row.settledAt - row.startedAt)}`) : "";
    const text = row.state === "fail" ? `${row.text}${duration}` : `${dim(row.text)}${tail}${duration}`;
    const [bold, plain] = settle(caps, row.state === "fail" ? "fail" : "ok", text);
    return !final && now() - row.settledAt < MOTION.settleFlashMs ? bold : plain;
  };

  const progressRow = (p: LadderProgress): string => {
    const label = p.label !== undefined ? asciify(caps, p.label) : "";
    if (p.total === undefined || p.total <= 0) return `  ${label}${label ? "  " : ""}${fmt(p, p.done)}`;
    const nums = `${Math.floor(Math.min(1, p.done / p.total) * 100)}%  ${fmt(p, p.done)} / ${fmt(p, p.total)}`;
    const text = truncate(label, Math.max(8, width - 2 - visibleWidth(nums) - 2), ellipsis(caps));
    // The bar's arithmetic: indent, label, meter, numbers, the meter takes what is left.
    const fixed = 2 + (text ? visibleWidth(text) + 2 : 0) + visibleWidth(nums) + 2 + 1;
    const cells = fitMeterWidth(caps, fixed);
    const head = `  ${text}${text ? "  " : ""}`;
    return cells === 0 ? `${head}${nums}` : `${head}${meter(caps, p.done / p.total, "accent", cells)}  ${nums}`;
  };

  /** One step's rows, plus progress and sub-steps while running. */
  const composeStep = (step: Step, final: boolean): string[] => {
    if (step.state === "pending") return [dim(`${pendingGlyph} ${step.label}`)];
    if (step.state === "skip") return [dim(`${pendingGlyph} ${step.label}  ${step.text}`)];
    if (step.state === "running") {
      const out = [`${paint(caps, currentGlyph, "accent")} ${step.label}  ${spinner()}${elapsed(step.startedAt!)}`];
      if (step.progress) out.push(progressRow(step.progress));
      for (const sub of step.subs) {
        if (sub.state === "running") out.push(`  ${spinner()} ${sub.label}${elapsed(sub.startedAt!)}`);
        else out.push(`  ${settledRow(sub, "", final)}`);
      }
      return out;
    }
    const n = step.subs.length;
    const tail = n > 0 ? dim(`  ${n} sub-step${n === 1 ? "" : "s"}`) : "";
    return [settledRow(step, tail, final)];
  };

  const compose = (final: boolean): string[] => {
    const groups = rows.map((step) => composeStep(step, final));
    // Settled steps fold first, pending second, each costing its counting line. A failed rung never folds.
    let head = 0;
    let tail = 0;
    const height = (): number =>
      (head > 0 ? 1 : 0) + groups.slice(head, groups.length - tail).reduce((n, g) => n + g.length, 0) + (tail > 0 ? 1 : 0);
    const foldable = (i: number): boolean => rows[i]!.state === "done" || rows[i]!.state === "skip";
    while (height() > budget && head < groups.length - tail - 1 && foldable(head)) head++;
    while (height() > budget && groups.length - tail - 1 > head && rows[groups.length - tail - 1]!.state === "pending") tail++;
    const out: string[] = [];
    if (head > 0) out.push(dim(`${symbol(caps, "ok")} ${head} done`));
    out.push(...groups.slice(head, groups.length - tail).flat());
    if (tail > 0) out.push(dim(`${pendingGlyph} ${tail} more`));
    // One step's rows past the budget: cut, never scroll.
    return out.slice(0, budget).map((row) => truncate(row, width, ellipsis(caps)));
  };

  const draw = (final = false): void => {
    const lines = compose(final);
    const block = lines.join("\n");
    if (block === lastBlock) return;
    lastBlock = block;
    write(`${up(drawn)}${lines.map((l) => `${ERASE_LINE}${l}\n`).join("")}${ERASE_BELOW}`);
    drawn = lines.length;
  };

  // Not claimed on an owned screen: the launcher hid the cursor; releasing here
  // flashes it back mid-screen.
  const showCursor = deps.screenOwned ? () => {} : claimCursor(write);
  draw();
  const timer = setIntervalImpl(() => {
    tick++;
    draw();
  }, MOTION.barFrameMs);
  const forgetInterrupt = releaseOnInterrupt(() => clearIntervalImpl(timer));

  /** The last write: block final (or erased), timer gone, cursor back. */
  const teardown = (erase: boolean): void => {
    if (finished) return;
    finished = true;
    climbing.delete(handle);
    clearIntervalImpl(timer);
    forgetInterrupt();
    if (erase) {
      write(`${up(drawn)}${ERASE_BELOW}`);
      drawn = 0;
    } else draw(true);
    showCursor();
  };

  const settleStep = (step: Step, state: Settled, text: string): void => {
    step.state = state;
    step.text = asciify(caps, text);
    step.settledAt = now();
    // A settling parent settles what it still had running.
    for (const sub of step.subs) settleSub(sub, state === "done" ? "done" : "fail", undefined);
    if (state === "fail" || rows.every((r) => r.state !== "pending" && r.state !== "running")) teardown(false);
    else draw();
  };

  const handle: Ladder = {
    start(id, label) {
      if (finished) return;
      const step = find(id);
      if (label !== undefined) step.label = step.text = asciify(caps, label);
      step.state = "running";
      step.startedAt = now();
      draw();
    },
    update(id, label) {
      if (finished) return;
      const step = find(id);
      step.label = step.text = asciify(caps, label);
      draw();
    },
    sub(id, label) {
      const step = find(id);
      const sub: Sub = { label: asciify(caps, label), text: "", state: "running", startedAt: now(), settledAt: 0 };
      if (!finished) {
        step.subs.push(sub);
        draw();
      }
      return {
        done: (text) => {
          settleSub(sub, "done", text);
          if (!finished) draw();
        },
        fail: (text) => {
          settleSub(sub, "fail", text);
          if (!finished) draw();
        },
      };
    },
    progress(id, p) {
      if (finished) return;
      const step = find(id);
      step.progress = { ...step.progress, ...p };
      draw();
    },
    done(id, text) {
      if (finished) return;
      const step = find(id);
      settleStep(step, "done", text ?? step.label);
    },
    fail(id, text) {
      if (finished) return;
      settleStep(find(id), "fail", text);
    },
    skip(id, why) {
      if (finished) return;
      settleStep(find(id), "skip", why);
    },
    stop() {
      teardown(true);
    },
  };
  climbing.add(handle);
  return handle;
}
