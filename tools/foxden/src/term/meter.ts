/**
 * The house bar meter: one horizontal gauge in the fox mark's block glyphs, so
 * a number the operator has to judge reads as a shape before digits.
 * Pure: capabilities in, string out. Colour goes through `paint`'s semantic
 * roles, so `NO_COLOR` and a dumb terminal degrade for free; `caps.unicode ===
 * false` swaps in ASCII. The head is drawn to eighth-of-a-cell precision with
 * the partial blocks (160 steps at width 20), which is what stops two boxes 3%
 * apart drawing the same bar; ASCII rounds to a whole cell.
 */

import type { Capabilities } from "./capabilities.ts";
import { paint, type Role } from "./render.ts";

/** Default meter width. */
export const METER_WIDTH = 20;

const FULL = "█";
const TRACK = "░";
/** Index 0 is "no partial cell at all": the head ends on a cell boundary. */
const PARTIALS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const;

const ASCII_FULL = "#";
const ASCII_TRACK = "-";

/** `fraction` of `width` cells filled in `role`, rest a dim track; always
 * exactly `width` visible cells so stacked meters line up. Out-of-range clamps
 * rather than throws: a `df` reporting 104% is real. */
export function meter(
  caps: Capabilities,
  fraction: number,
  role: Role,
  width: number = METER_WIDTH,
): string {
  const clamped = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
  const cells = Math.max(1, Math.trunc(width));

  // Empty segments are skipped: `paint(caps, "", role)` is escapes around
  // nothing: invisible on a terminal, visible in SGR-stripping snapshots.
  const join = (head: string, track: string): string =>
    (head ? paint(caps, head, role) : "") + (track ? paint(caps, track, "dim") : "");

  if (!caps.unicode) {
    const filled = Math.round(clamped * cells);
    return join(ASCII_FULL.repeat(filled), ASCII_TRACK.repeat(cells - filled));
  }

  const exact = clamped * cells;
  const full = Math.floor(exact);
  // `full === cells` only at fraction 1, where no partial fits.
  const partial = full < cells ? PARTIALS[Math.floor((exact - full) * 8)]! : "";
  return join(FULL.repeat(full) + partial, TRACK.repeat(cells - full - (partial ? 1 : 0)));
}

/** Below this a bar is decoration, not shape. Exported so a test pins the floor.
 * #692 and #695 each added a `fitMeterWidth` and `main` carried both; this is
 * the survivor: the permissive floor, with a `max` parameter. */
export const MIN_METER_WIDTH = 6;

/** Meter width on a `caps.columns` line already spending `fixedCells` on text,
 * or 0 when it does not fit (the caller then prints numbers alone). A wrapped
 * meter breaks to column 0 and reads as a second, emptier bar. */
export function fitMeterWidth(
  caps: Pick<Capabilities, "columns">,
  fixedCells: number,
  max: number = METER_WIDTH,
): number {
  const room = caps.columns - fixedCells;
  if (room < MIN_METER_WIDTH) return 0;
  return Math.min(max, room);
}
