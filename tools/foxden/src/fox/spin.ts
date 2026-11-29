/**
 * The spin-in: a Y-axis rotation from edge-on to square. No depth buffer in a
 * half-block grid, so it is sprite-style: each frame projects onto a narrower
 * width (`cos θ`) and the far half draws in its `shadow` role, so the turn reads
 * as solid rather than a flat squash. Roles, palette and the exposed-ink rule
 * are untouched, so `emitFox` renders frames as it renders the mark.
 * Pure: grid in, grids out; `banner.ts` decides whether to play them (§9.8) and
 * how fast. Frames keep the mark's width so line counts never change.
 */
import type { FoxGrid } from "./emit.ts";
import type { Role } from "./grid.ts";

/** Frames before the mark settles, excluding the final one: ~13 fps for half
 * a second (§9.8 rule 1). */
export const SPIN_FRAMES = 7;

/** Roles that get a "far side" shade. Ink, ruff and eye stay: a shaded ruff
 * reads as dirty, and the eyes are what you track. */
const SHADED: ReadonlySet<Role> = new Set<Role>(["accent", "highlight", "ear"]);

/** One frame at angle `theta` (radians, 0 = facing you, π/2 = edge-on). Output
 * width equals input width; columns outside the silhouette are transparent. */
export function rotateY(grid: FoxGrid, theta: number): FoxGrid {
  const width = grid[0]?.length ?? 0;
  const cx = (width - 1) / 2;
  const cos = Math.cos(theta);
  if (cos <= 0.02) return grid.map((row) => row.map(() => null));
  return grid.map((row) =>
    row.map((_, x) => {
      const source = cx + (x - cx) / cos;
      if (source < -0.5 || source > width - 0.5) return null;
      const role = row[Math.round(source)] ?? null;
      // Half turning away from the light: only while visibly turned.
      const far = theta > 0.15 && x - cx > 0;
      return far && role !== null && SHADED.has(role) ? "shadow" : role;
    }),
  );
}

/** Frames in order, edge-on sliver → the mark. The last element is `grid`
 * unchanged, so the caller ends on the frame every later repaint (blink,
 * glances) assumes. Eased to decelerate into place. */
export function spinInFrames(grid: FoxGrid, frames = SPIN_FRAMES): FoxGrid[] {
  const out: FoxGrid[] = [];
  for (let i = 0; i < frames; i++) {
    const t = i / frames; // 0 → just under 1
    const eased = 1 - (1 - t) * (1 - t); // ease-out
    out.push(rotateY(grid, (Math.PI / 2) * (1 - eased)));
  }
  out.push(grid);
  return out;
}
