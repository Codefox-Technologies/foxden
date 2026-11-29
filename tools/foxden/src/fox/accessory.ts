/** Command accessories: the fox puts on the tool of the job at hand-over. The mark stays generated (PRD §9.8 rule 5);
 * an accessory is only an overlay painted onto a copy of that grid, so regenerating `fox.data.ts` carries every
 * accessory with it. Roles come from the fox's own palette (`fox/grid.ts`), which keeps them legible across all four
 * rendering tiers of §9.7. A command with no entry hands over the plain mark. */

import type { FoxGrid } from "./emit.ts";
import type { Role } from "./grid.ts";

/** One overlay: rows of single-char role codes anchored at (x, y). `.` leaves the cell alone. */
interface Patch {
  x: number;
  y: number;
  rows: readonly string[];
}

const CODE_TO_ROLE: Readonly<Record<string, Role>> = {
  a: "accent",
  s: "shadow",
  h: "highlight",
  e: "ear",
  r: "ruff",
  u: "ruffsh",
  i: "ink",
};

export interface Accessory {
  /** Shown next to the fox at hand-over. */
  caption: string;
  patches: readonly Patch[];
}

/** `doctor`: the head mirror: a ruff-white disc with an ink pupil between the ears, over a brow band. */
const HEAD_MIRROR: Accessory = {
  caption: "checking this box",
  patches: [
    {
      x: 13,
      y: 5,
      rows: ["..rrrr..", ".rriirr.", ".rriirr.", "..rrrr.."],
    },
    {
      x: 5,
      y: 9,
      rows: ["rrrrrrrrrrrrrrrrrrrrrrrr", "uuuuuuuuuuuuuuuuuuuuuuuu"],
    },
  ],
};

/** `init`: the hard hat. `highlight` is the lightest coat facet, so it reads safety-yellow on every tier; `shadow` is the brim. */
const HARD_HAT: Accessory = {
  caption: "installing on this box",
  patches: [
    { x: 14, y: 3, rows: ["hhhhhh"] },
    { x: 12, y: 4, rows: ["hhhhhhhhhh"] },
    { x: 11, y: 5, rows: ["hhhhhhhhhhhh"] },
    { x: 8, y: 6, rows: ["hhhhhhhhhhhhhhhhhh"] },
    { x: 9, y: 7, rows: ["ssssssssssssssss"] },
  ],
};

/** `update`: a ruff-white arrow pulling a new tag down onto the brow. */
const DOWN_ARROW: Accessory = {
  caption: "pulling a new version down",
  patches: [
    { x: 16, y: 3, rows: ["rr", "rr", "rr"] },
    { x: 14, y: 6, rows: ["rrrrrr"] },
    { x: 15, y: 7, rows: ["rrrr"] },
    { x: 16, y: 8, rows: ["rr"] },
  ],
};


/** `status`: three rising bars: the one shape that reads as "how is it doing" at ten cells wide. */
const SIGNAL_BARS: Accessory = {
  caption: "reading what is running",
  patches: [
    { x: 11, y: 4, rows: ["rr", "rr"] },
    { x: 15, y: 2, rows: ["rr", "rr", "rr", "rr"] },
    { x: 19, y: 0, rows: ["rr", "rr", "rr", "rr", "rr", "rr"] },
  ],
};

/** `logs`: a ruff page over the brow with `ruffsh` text, ragged the way a tail of output is. */
const PAGE: Accessory = {
  caption: "tailing the output",
  patches: [
    { x: 10, y: 5, rows: ["rrrrrrrrrrrrrr"] },
    { x: 10, y: 6, rows: ["ruuuuuuuuuuu.r"] },
    { x: 10, y: 7, rows: ["ruuuuuuu.....r"] },
    { x: 10, y: 8, rows: ["ruuuuuuuuu...r"] },
    { x: 10, y: 9, rows: ["rrrrrrrrrrrrrr"] },
  ],
};

/** `restart`: the power mark between the ears: a ring broken at the top with a stem through the break. */
const POWER: Accessory = {
  caption: "cycling the stack",
  patches: [
    { x: 12, y: 0, rows: ["....rr...."] },
    { x: 12, y: 1, rows: [".rr.rr.rr."] },
    { x: 12, y: 2, rows: ["rr..rr..rr"] },
    { x: 12, y: 3, rows: ["rr......rr"] },
    { x: 12, y: 4, rows: [".rr....rr."] },
    { x: 12, y: 5, rows: ["..rrrrrr.."] },
  ],
};

/** `backup`: the crate, strapped and carried above the head. */
const CRATE: Accessory = {
  caption: "taking a copy off this box",
  patches: [
    { x: 11, y: 2, rows: ["rrrrrrrrrrrr"] },
    { x: 11, y: 3, rows: ["ruuuurruuuur"] },
    { x: 11, y: 4, rows: ["ruuuurruuuur"] },
    { x: 11, y: 5, rows: ["rrrrrrrrrrrr"] },
  ],
};

/** `mcp`: the plug: two prongs and a body (Claude into the suite). */
const PLUG: Accessory = {
  caption: "wiring Claude into the suite",
  patches: [
    { x: 13, y: 0, rows: [".rr..rr.", ".rr..rr."] },
    { x: 13, y: 2, rows: ["rrrrrrrr", "rrrrrrrr"] },
    { x: 13, y: 4, rows: ["..rrrr..", "..rrrr.."] },
  ],
};

/** `connect`: the mast, with a wave coming off each side. */
const ANTENNA: Accessory = {
  caption: "pointing foxden at a box",
  patches: [
    { x: 16, y: 0, rows: ["rr", "rr", "rr", "rr", "rr", "rr"] },
    { x: 13, y: 1, rows: ["rr"] },
    { x: 11, y: 2, rows: ["rr"] },
    { x: 19, y: 1, rows: ["rr"] },
    { x: 21, y: 2, rows: ["rr"] },
  ],
};

/** `config`: two slider tracks with knobs at different values: the `.env` contract config edits. */
const SLIDERS: Accessory = {
  caption: "reading and setting the contract",
  patches: [
    { x: 8, y: 7, rows: ["uuurruuuuuuuuuuu"] },
    { x: 8, y: 9, rows: ["uuuuuuuuuurruuuu"] },
  ],
};

export const ACCESSORIES: Readonly<Record<string, Accessory>> = {
  doctor: HEAD_MIRROR,
  checkup: HEAD_MIRROR,
  init: HARD_HAT,
  update: DOWN_ARROW,
  status: SIGNAL_BARS,
  logs: PAGE,
  restart: POWER,
  backup: CRATE,
  mcp: PLUG,
  connect: ANTENNA,
  config: SLIDERS,
};

export function accessoryFor(command: string): Accessory | null {
  return Object.hasOwn(ACCESSORIES, command) ? ACCESSORIES[command]! : null;
}

/** The grid with an accessory painted on. Out-of-bounds cells are dropped rather than growing it: the hand-over
 * repaint relies on the line count staying equal. */
export function applyAccessory(grid: FoxGrid, accessory: Accessory): FoxGrid {
  const out = grid.map((row) => [...row]);
  for (const patch of accessory.patches) {
    patch.rows.forEach((rowSpec, dy) => {
      const y = patch.y + dy;
      const row = out[y];
      if (!row) return;
      Array.from(rowSpec).forEach((code, dx) => {
        const role = CODE_TO_ROLE[code];
        if (!role) return; // "." and anything unknown: leave the fox alone
        const x = patch.x + dx;
        if (x < 0 || x >= row.length) return;
        row[x] = role;
      });
    });
  }
  return out;
}
