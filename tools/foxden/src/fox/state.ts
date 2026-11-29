/**
 * The fox's states: UX plan §4 M7, PRD §9.4: "state is carried by colour, not
 * by eyebrows". Every state is a *palette* operation over the generated mark
 * (for sleep, over `closeEyes` of it): never new art, so `gen-fox.ts --check`
 * has nothing to say and every frame keeps the mark's cell mask.
 *  - **success**: one settle flash on the ears. The plan says "ears perk",
 *    but the tips sit in grid row 0 with no cell to shift into.
 *  - **error**: coat recoated toward ink, static, while the card is up.
 *  - **sleeping**: eyes shut, coat dimmer; `sleepingBreath` adds a slow cycle.
 *    Waking is the caller's.
 * All pure: `(caps, theme) → strings / frames`, returning "" / [] under every
 * condition `foxBlock` does. `playFrames` is the one driver. At the 16-colour
 * tier roles map to fixed ANSI slots, so every state equals the mark and the
 * driver paints nothing: "no fox below 16 colours", one tier early.
 */
import type { Capabilities } from "../term/capabilities.ts";
import { changedLines, paintLines } from "../term/blinker.ts";
import { MOTION } from "../term/motion.ts";
import { defaultStreams } from "../term/streams.ts";
import { emitFox, type ColorTier, type FoxGrid, type Theme } from "./emit.ts";
import { FOX_STANDARD_DARK, FOX_STANDARD_LIGHT } from "./fox.data.ts";
import { PALETTE, type PaletteRole } from "./grid.ts";
import { closeEyes } from "./index.ts";

type Rgb = readonly [number, number, number];
type Coat = Readonly<Record<PaletteRole, Rgb>>;

export interface FoxFrame {
  block: string;
  holdMs: number;
}

/** Tintable roles: ruff and ink never move, the eyes are what you track. */
const COAT: readonly PaletteRole[] = ["accent", "shadow", "highlight", "ear"];

const BLACK: Rgb = [0, 0, 0];

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as unknown as Rgb;
}

function grey([r, g, b]: Rgb): Rgb {
  const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  return [y, y, y];
}

/** `coat` with `f` applied to every coat facet; ruff and ink pass through. */
function tint(coat: Coat, f: (rgb: Rgb) => Rgb): Coat {
  const out: Record<PaletteRole, Rgb> = { ...coat };
  for (const role of COAT) out[role] = f(coat[role]);
  return out;
}

function markGrid(theme: Theme): FoxGrid {
  return theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
}

/** The tier to draw in, or null under `foxBlock`'s own "" rule. */
function tier(caps: Capabilities): ColorTier | null {
  if (!caps.fox || caps.color === "none") return null;
  return caps.color;
}

// success

/** How far the ears step toward highlight: a perk, still ears. */
const PERK = 0.55;

/** Ears brightened for `MOTION.settleFlashMs`; play with `{ loop: false }`,
 * which repaints the open mark at the end. [] when the fox is off. */
export function successFrame(caps: Capabilities, theme: Theme): FoxFrame[] {
  const color = tier(caps);
  if (!color) return [];
  const palette: Coat = { ...PALETTE, ear: mix(PALETTE.ear, PALETTE.highlight, PERK) };
  return [
    {
      block: emitFox(markGrid(theme), { color, theme, palette }),
      holdMs: MOTION.settleFlashMs,
    },
  ];
}

// error

/** Colour mostly gone, then stepped toward ink; facets keep their order. */
const ERROR_DESATURATE = 0.7;
const ERROR_DARKEN = 0.3;

/** Static for the life of an error card; eyes and ruff untouched. */
export function errorBlock(caps: Capabilities, theme: Theme): string {
  const color = tier(caps);
  if (!color) return "";
  const palette = tint(PALETTE, (rgb) => mix(mix(rgb, grey(rgb), ERROR_DESATURATE), BLACK, ERROR_DARKEN));
  return emitFox(markGrid(theme), { color, theme, palette });
}

// sleeping

/** One dimming step (the breath goes one further), toward ink on either theme. */
const SLEEP_DIM = 0.3;
const SLEEP_DIM_DEEP = 0.45;

function sleepingPalette(dim: number): Coat {
  return tint(PALETTE, (rgb) => mix(mix(rgb, grey(rgb), dim), BLACK, dim));
}

/** The mark after `MOTION.sleepAfterMs` of nothing; waking is the caller's. */
export function sleepingBlock(caps: Capabilities, theme: Theme): string {
  const color = tier(caps);
  if (!color) return "";
  return emitFox(closeEyes(markGrid(theme)), {
    color,
    theme,
    palette: sleepingPalette(SLEEP_DIM),
  });
}

/** `sleepingBlock` and a dimmer step, holds making one ~4 s breath. */
export function sleepingBreath(caps: Capabilities, theme: Theme): FoxFrame[] {
  const color = tier(caps);
  if (!color) return [];
  const grid = closeEyes(markGrid(theme));
  return [
    { block: sleepingBlock(caps, theme), holdMs: MOTION.sleepBreathMs / 2 },
    {
      block: emitFox(grid, { color, theme, palette: sleepingPalette(SLEEP_DIM_DEEP) }),
      holdMs: MOTION.sleepBreathMs / 2,
    },
  ];
}

// the driver

type TimeoutHandle = ReturnType<typeof setTimeout>;

export interface PlayOptions {
  open: string;
  row: number;
  write?: (s: string) => void;
  setTimeoutImpl?: (fn: () => void, ms: number) => TimeoutHandle;
  clearTimeoutImpl?: (h: TimeoutHandle) => void;
  /** Cycle until `stop()`; `false` plays once, ending on the open mark. */
  loop?: boolean;
}

export interface Player {
  stop(): void;
}

const IDLE: Player = { stop() {} };

/** Paints `frames` at absolute rows (save → jump → write → restore, as
 * `startBlinking` does), only the lines differing from `open`; first frame
 * synchronous, each next after the previous hold. Idle: nothing written or
 * scheduled: with no frames, no row, a wrong height, or no difference; the
 * 16-colour tier lands there by design. */
export function playFrames(frames: readonly FoxFrame[], opts: PlayOptions): Player {
  const write = opts.write ?? defaultStreams().out;
  const setTimeoutImpl =
    opts.setTimeoutImpl ?? ((fn: () => void, ms: number) => setTimeout(fn, ms) as TimeoutHandle);
  const clearTimeoutImpl = opts.clearTimeoutImpl ?? ((h: TimeoutHandle) => clearTimeout(h));
  const loop = opts.loop ?? true;

  const openLines = opts.open.split("\n");
  const split = frames.map((f) => f.block.split("\n"));
  if (opts.row < 1 || frames.length === 0) return IDLE;
  if (split.some((lines) => lines.length !== openLines.length)) return IDLE;
  const dirty = changedLines(openLines, split);
  if (dirty.length === 0) return IDLE;

  let timer: TimeoutHandle | null = null;
  let stopped = false;
  let showingOpen = true;

  const show = (lines: readonly string[]): void => {
    paintLines(write, opts.row, dirty, lines);
    showingOpen = lines === openLines;
  };

  const step = (i: number): void => {
    if (stopped) return;
    if (i === frames.length) {
      if (loop) {
        step(0);
        return;
      }
      show(openLines);
      timer = null;
      return;
    }
    show(split[i]!);
    timer = setTimeoutImpl(() => step(i + 1), frames[i]!.holdMs);
  };

  step(0);

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearTimeoutImpl(timer);
      if (!showingOpen) show(openLines);
    },
  };
}
