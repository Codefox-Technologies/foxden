/**
 * How far to scroll a box this frame while a dragged card is held near one of
 * its edges (Dorian: "improve the scrolling user experience"): nothing
 * in the middle, faster the closer to an edge, full speed at the edge and a
 * little past it, since a hand overshoots. Negative is towards `start`.
 */
export function edgeSpeed(pos: number, start: number, end: number, zone = 64, max = 20): number {
  // A short box keeps a middle where nothing moves.
  const near = Math.min(zone, (end - start) / 4);
  if (near <= 0 || pos < start - zone || pos > end + zone) return 0;
  if (pos < start + near) return -Math.ceil(max * Math.min(1, (start + near - pos) / near));
  if (pos > end - near) return Math.ceil(max * Math.min(1, (pos - end + near) / near));
  return 0;
}
