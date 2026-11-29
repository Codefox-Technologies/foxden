/**
 * Pointer intent between a trigger and the floating panel it opened, headless so
 * Node tests it. A pointer travelling from one to the other crosses a gap, and
 * on a diagonal it crosses the corners of neighbouring rows: inside the grace
 * area (the convex hull of where it left and the panel) the panel stays open.
 * A tooltip uses the trigger's whole rectangle as its start (WCAG 1.4.13: the
 * hint can be hovered); a submenu uses the point the pointer left from, Radix's
 * safe triangle, so a pointer moving down the parent menu closes it at once.
 */
export type Point = { x: number; y: number };
export type Box = { left: number; top: number; right: number; bottom: number };

function corners(box: Box, pad = 0): Point[] {
  return [
    { x: box.left - pad, y: box.top - pad },
    { x: box.right + pad, y: box.top - pad },
    { x: box.right + pad, y: box.bottom + pad },
    { x: box.left - pad, y: box.bottom + pad },
  ];
}

/** Bastian's monotone chain: the convex hull, counter-clockwise, without collinear points. */
export function hull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (const p of sorted.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Even-odd ray cast; a point on an edge may land either side, which a pointer never notices. */
export function inPolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function inBox(point: Point, box: Box, pad = 0): boolean {
  return point.x >= box.left - pad && point.x <= box.right + pad && point.y >= box.top - pad && point.y <= box.bottom + pad;
}

/** Whether the pointer is still on its way from `from` (a box, or the point it left) to `to`. */
export function inGrace(point: Point, from: Box | Point, to: Box, pad = 4): boolean {
  // A DOMRect has x and y too, so the box is told apart by its edges.
  const start = "left" in from ? corners(from, pad) : [from];
  return inPolygon(point, hull([...start, ...corners(to, pad)]));
}
