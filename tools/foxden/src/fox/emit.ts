/**
 * Fox emission: PRD Appendix C "Emission", §9.5 (the exposed-ink flip is
 * resolved here, not re-flooded), §9.7 (four tiers). Pure; the theme is the
 * caller's (`term/banner.ts`'s `bannerTheme`, default dark).
 */

import { PALETTE, type PaletteRole, type Role } from "./grid.ts";

export type ColorTier = "truecolor" | "256" | "16";
export type Theme = "dark" | "light";

export interface EmitOptions {
  color: ColorTier;
  theme: Theme;
  /** The coat (PRD §9.3's species system); defaults to the Codefox coat. */
  palette?: Readonly<Record<PaletteRole, readonly [number, number, number]>>;
}

export type FoxGrid = readonly (readonly (Role | null)[])[];

const UPPER_HALF = "▀"; // ▀
const LOWER_HALF = "▄"; // ▄
const RESET = "\x1b[0m";

/** ink_flipped is grid.ts's flood-fill synthetic role (§9.5), baked into the
 * dark grid only; emission resolves it to a real role per theme. */
function resolveRole(role: Role, theme: Theme): PaletteRole {
  if (role === "ink_flipped") return theme === "dark" ? "ruff" : "ink";
  // The nose's white outline: ruff on either theme, present only in the dark
  // grid, where the black nose needs it to read.
  if (role === "ink_stroke") return "ruff";
  return role;
}

const XTERM_CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

function nearestLevelIndex(v: number): number {
  let bestIndex = 0;
  let bestDist = Infinity;
  for (let i = 0; i < XTERM_CUBE_LEVELS.length; i++) {
    const dist = Math.abs(v - XTERM_CUBE_LEVELS[i]!);
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/** Nearest xterm-256 colour index: the 6x6x6 cube (16-231) vs the 24-step gray ramp (232-255). */
function nearestXterm256(r: number, g: number, b: number): number {
  const ri = nearestLevelIndex(r);
  const gi = nearestLevelIndex(g);
  const bi = nearestLevelIndex(b);
  const cr = XTERM_CUBE_LEVELS[ri]!;
  const cg = XTERM_CUBE_LEVELS[gi]!;
  const cb = XTERM_CUBE_LEVELS[bi]!;
  const cubeIndex = 16 + 36 * ri + 6 * gi + bi;
  const cubeDist = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;

  let grayIndex = 232;
  let grayDist = Infinity;
  for (let i = 0; i < 24; i++) {
    const val = 8 + i * 10;
    const dist = (r - val) ** 2 + (g - val) ** 2 + (b - val) ** 2;
    if (dist < grayDist) {
      grayDist = dist;
      grayIndex = 232 + i;
    }
  }

  return cubeDist <= grayDist ? cubeIndex : grayIndex;
}

// Keyed by colour, not role: keying by role served Codefox orange for every
// species, since a recoat maps one role to a different cube entry.
const XTERM256_CACHE = new Map<number, number>();

function rgbToXterm256([r, g, b]: readonly [number, number, number]): number {
  const key = (r << 16) | (g << 8) | b;
  const cached = XTERM256_CACHE.get(key);
  if (cached !== undefined) return cached;
  const code = nearestXterm256(r, g, b);
  XTERM256_CACHE.set(key, code);
  return code;
}

// --- Tier 16: roles map to themeable ANSI slots, never literal hexes (§9.7).
// Background code is always foreground + 10 (30-37 -> 40-47, 90-97 -> 100-107).

const ANSI16_FG: Readonly<Record<PaletteRole, number>> = {
  accent: 33, // yellow: primary coat
  highlight: 93, // bright yellow: lightest coat facet
  shadow: 31, // red: darker coat facet
  ear: 31, // red: darkest coat facet; no distinct "dark red" slot in 16 colours
  ruff: 97, // bright white: near-white ruff
  ruffsh: 37, // white: ruff shadow, dimmer than bright white
  ink: 30, // black: eyes / muzzle tip
};

type Coat = Readonly<Record<PaletteRole, readonly [number, number, number]>>;

function fgParams(role: PaletteRole, tier: ColorTier, coat: Coat): string {
  if (tier === "truecolor") {
    const [r, g, b] = coat[role];
    return `38;2;${r};${g};${b}`;
  }
  if (tier === "256") {
    return `38;5;${rgbToXterm256(coat[role])}`;
  }
  // §9.7 forbids literal hexes here, so no coat travels: every species
  // collapses to the same eight slots.
  return `${ANSI16_FG[role]}`;
}

function bgParams(role: PaletteRole, tier: ColorTier, coat: Coat): string {
  if (tier === "truecolor") {
    const [r, g, b] = coat[role];
    return `48;2;${r};${g};${b}`;
  }
  if (tier === "256") {
    return `48;5;${rgbToXterm256(coat[role])}`;
  }
  return `${ANSI16_FG[role] + 10}`;
}

/** One grid row (top + bottom pixel row) as `▀`/`▄`/space, sharing one SGR
 * sequence across runs of identical pairs. */
function emitRow(topRow: readonly (Role | null)[], bottomRow: readonly (Role | null)[], opts: EmitOptions): string {
  const coat = opts.palette ?? PALETTE;
  const width = topRow.length;
  let line = "";
  let runKey: string | null = null;
  let runGlyph = "";

  const flush = () => {
    if (runKey === null) return;
    line += `\x1b[${runKey}m${runGlyph}`;
  };

  for (let x = 0; x < width; x++) {
    const topRaw = topRow[x] ?? null;
    const bottomRaw = bottomRow[x] ?? null;
    const top = topRaw === null ? null : resolveRole(topRaw, opts.theme);
    const bottom = bottomRaw === null ? null : resolveRole(bottomRaw, opts.theme);

    let key: string;
    let glyph: string;
    if (top === null && bottom === null) {
      key = "0";
      glyph = " ";
    } else if (top === null) {
      // Top transparent: bottom pixel as the lower half-block's foreground.
      key = fgParams(bottom!, opts.color, coat);
      glyph = LOWER_HALF;
    } else if (bottom === null) {
      // Bottom transparent: top pixel as the upper half-block's foreground.
      key = fgParams(top, opts.color, coat);
      glyph = UPPER_HALF;
    } else {
      key = `${fgParams(top, opts.color, coat)};${bgParams(bottom, opts.color, coat)}`;
      glyph = UPPER_HALF;
    }

    if (key === runKey) {
      runGlyph += glyph;
    } else {
      flush();
      runKey = key;
      runGlyph = glyph;
    }
  }
  flush();
  line += RESET;
  return line;
}

/** A fox grid as ANSI text; each line is two grid rows (§9.2's half-block
 * doubling), an odd height's dangling row reading as transparent. */
export function emitFox(grid: FoxGrid, opts: EmitOptions): string {
  const height = grid.length;
  const width = height > 0 ? (grid[0]?.length ?? 0) : 0;
  const emptyRow: readonly (Role | null)[] = new Array(width).fill(null);
  const lines: string[] = [];

  for (let y = 0; y < height; y += 2) {
    const topRow = grid[y] ?? emptyRow;
    const bottomRow = grid[y + 1] ?? emptyRow;
    lines.push(emitRow(topRow, bottomRow, opts));
  }

  return lines.join("\n");
}
