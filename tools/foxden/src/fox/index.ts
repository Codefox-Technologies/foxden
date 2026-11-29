/** The single call-site API for the fox mark: resolve capabilities and a theme
 * once, then ask for a block of text. Everything else in `fox/` is plumbing. */

import type { Capabilities } from "../term/capabilities.ts";
import { accessoryFor, applyAccessory } from "./accessory.ts";
import { emitFox, type FoxGrid, type Theme } from "./emit.ts";
import { recoatPalette } from "./grid.ts";
import { spinInFrames } from "./spin.ts";
import {
  FOX_MICRO_DARK,
  FOX_MICRO_LIGHT,
  FOX_STANDARD_DARK,
  FOX_STANDARD_LIGHT,
} from "./fox.data.ts";

/** A species coat's palette, or `{}` so an accent-less mark renders unchanged. */
function coat(accentHex: string | null): { palette?: ReturnType<typeof recoatPalette> } {
  return accentHex ? { palette: recoatPalette(accentHex) } : {};
}

/** The standard fox as ANSI text, "" when it should not render (`caps.fox`
 * encodes every §9.8 condition; colour-off is belt-and-braces). */
export function foxBlock(caps: Capabilities, theme: Theme, accentHex: string | null = null): string {
  if (!caps.fox) return "";
  if (caps.color === "none") return "";

  const grid = theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
  return emitFox(grid, { color: caps.color, theme, ...coat(accentHex) });
}

/** The intro's turn-to-face-you: one ANSI block per frame, the last being
 * exactly `foxBlock`. Empty wherever `foxBlock` is. */
export function foxSpinBlocks(
  caps: Capabilities,
  theme: Theme,
  accentHex: string | null = null,
): string[] {
  if (!caps.fox) return [];
  if (caps.color === "none") return [];
  const color = caps.color;
  const grid = theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
  return spinInFrames(grid).map((frame) => emitFox(frame, { color, theme, ...coat(accentHex) }));
}

/** The eye band: nose below, brow/ears (and accessories, same roles) above.
 * Bounded both ends so a blink cannot steal doctor's head-mirror pupil. */
const EYE_TOP_ROW = 14;
const NOSE_START_ROW = 20;

/** Is `y` inside the eye band? */
function isEyeRow(y: number): boolean {
  return y >= EYE_TOP_ROW && y < NOSE_START_ROW;
}

/** Exported for `fox/state.ts`'s sleeping frames: the same eye band. */
export function closeEyes(grid: FoxGrid): FoxGrid {
  return grid.map((row, y) =>
    row.map((role) => (isEyeRow(y) && role === "ink" ? "shadow" : role)),
  );
}

/** Eyes closed: the banner's one-shot blink (§9.8). `foxBlock`'s dimensions. */
export function foxBlinkBlock(caps: Capabilities, theme: Theme): string {
  if (!caps.fox) return "";
  if (caps.color === "none") return "";

  const grid = theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
  return emitFox(closeEyes(grid), { color: caps.color, theme });
}

/** The mark wearing `command`'s accessory; "" under every §9.8 condition and
 * for a command with none, so the caller's "did I get art?" is `foxBlock`'s. */
export function foxAccessoryBlock(
  caps: Capabilities,
  theme: Theme,
  command: string,
): string {
  if (!caps.fox) return "";
  if (caps.color === "none") return "";
  const accessory = accessoryFor(command);
  if (!accessory) return "";

  const grid = theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
  return emitFox(applyAccessory(grid, accessory), { color: caps.color, theme });
}

/** Eyes shifted one cell: each ink run slides a column and the vacated cell
 * takes the colour beyond that edge. Untouched when it would run off the grid
 * or the donor is transparent, keeping the silhouette intact. */
function shiftEyes(grid: FoxGrid, dx: -1 | 1): FoxGrid {
  return grid.map((row, y) => {
    if (!isEyeRow(y) || !row.includes("ink")) return row;
    const shifted = [...row];
    let start = -1;
    for (let x = 0; x <= row.length; x++) {
      const isInk = row[x] === "ink";
      if (isInk && start < 0) start = x;
      if (isInk || start < 0) continue;
      // `x` is one past the run that began at `start`.
      const lead = dx === 1 ? x : start - 1;
      const vacated = dx === 1 ? start : x - 1;
      const donor = row[dx === 1 ? start - 1 : x];
      if (lead >= 0 && lead < row.length && donor != null) {
        shifted[lead] = "ink";
        shifted[vacated] = donor;
      }
      start = -1;
    }
    return shifted;
  });
}

/** The mark looking one cell left or right: `foxBlock`'s geometry and guards. */
export function foxGlanceBlock(caps: Capabilities, theme: Theme, dx: -1 | 1): string {
  if (!caps.fox) return "";
  if (caps.color === "none") return "";

  const grid = theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
  return emitFox(shiftEyes(grid, dx), { color: caps.color, theme });
}

/** The micro mark (10 × 5) in a product's coat (§9.2 size, §9.3 species; null
 * = Codefox). Ten columns is the PRD's legibility floor: no smaller size
 * exists, so callers drop the art instead. */
export function foxMicroBlock(caps: Capabilities, theme: Theme, accentHex: string | null): string {
  if (!caps.fox) return "";
  if (caps.color === "none") return "";

  const grid = theme === "dark" ? FOX_MICRO_DARK : FOX_MICRO_LIGHT;
  return emitFox(grid, { color: caps.color, theme, palette: recoatPalette(accentHex) });
}

/** The halves do not touch until row 6: what lets an ear lean intact. */
const EAR_ROWS = 6;

/** One ear leaning a cell outward: the whole half-row slides into the
 * generator's three empty side columns. Rows past `EAR_ROWS` sit it out:
 * there the halves have met, and shifting one splits the brow. */
function flickEar(grid: FoxGrid, side: -1 | 1): FoxGrid {
  const width = grid[0]?.length ?? 0;
  const mid = Math.floor(width / 2);
  return grid.map((row, y) => {
    if (y >= EAR_ROWS) return row;
    // A filled centre means the halves are joined; shifting one would tear it.
    if (row[mid - 1] != null || row[mid] != null) return row;
    return row.map((role, x) => {
      const mine = side === -1 ? x < mid : x >= mid;
      if (!mine) return role;
      const source = x - side;
      // Same-half donor only: a lean never drags the other ear across.
      const inHalf = side === -1 ? source >= 0 && source < mid : source >= mid && source < width;
      return inHalf ? (row[source] ?? null) : null;
    });
  });
}

/** The grid a gesture starts from, wearing `command`'s accessory if any. */
function gestureGrid(theme: Theme, command: string | null): FoxGrid {
  const grid = theme === "dark" ? FOX_STANDARD_DARK : FOX_STANDARD_LIGHT;
  const accessory = command ? accessoryFor(command) : null;
  return accessory ? applyAccessory(grid, accessory) : grid;
}

/** Every ambient-idle frame, same geometry so they swap in place. */
export interface FoxGestures {
  open: string;
  shut: string;
  glances: string[];
  twitches: string[];
}

/** The whole repertoire in one call, optionally wearing a command's accessory
 * so the fox stays alive THROUGH it. Null when `foxBlock` is "". */
export function foxGestures(
  caps: Capabilities,
  theme: Theme,
  command: string | null = null,
): FoxGestures | null {
  if (!caps.fox) return null;
  if (caps.color === "none") return null;
  const color = caps.color;
  const grid = gestureGrid(theme, command);
  const draw = (g: FoxGrid) => emitFox(g, { color, theme });
  return {
    open: draw(grid),
    shut: draw(closeEyes(grid)),
    glances: [draw(shiftEyes(grid, -1)), draw(shiftEyes(grid, 1))],
    twitches: [draw(flickEar(grid, -1)), draw(flickEar(grid, 1))],
  };
}
