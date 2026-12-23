/**
 * No DOM and no drag library. Every answer is read from the boxes the items had when the drag began:
 * judging the pointer against the slid layout is what makes a list flicker between two answers.
 */
export interface Box { pos: number; size: number }

/** The number of other items whose middle lies before the pointer. */
export function landingIndex(order: readonly string[], boxes: ReadonlyMap<string, Box>, source: string, at: number): number {
  let n = 0;
  for (const id of order) {
    if (id === source) continue;
    const b = boxes.get(id);
    if (b && b.pos + b.size / 2 < at) n++;
  }
  return n;
}

/** `to` is an index in the list without `source`. */
export function moved<T>(order: readonly T[], source: T, to: number): T[] {
  const rest = order.filter((x) => x !== source);
  if (rest.length === order.length) return [...order];
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, source);
  return rest;
}

/**
 * Along the list's axis, from the items' own sizes and the gap between the first two. Items that don't
 * move are left out.
 */
export function shifts(order: readonly string[], boxes: ReadonlyMap<string, Box>, source: string, to: number): Map<string, number> {
  const out = new Map<string, number>();
  const known = order.filter((id) => boxes.has(id));
  if (known.length < 2) return out;
  const first = boxes.get(known[0]!)!, second = boxes.get(known[1]!)!;
  const gap = Math.max(0, second.pos - first.pos - first.size);
  let pos = Math.min(...known.map((id) => boxes.get(id)!.pos));
  for (const id of moved(known, source, to)) {
    const b = boxes.get(id)!;
    if (Math.abs(pos - b.pos) > 0.5) out.set(id, pos - b.pos);
    pos += b.size + gap;
  }
  return out;
}
