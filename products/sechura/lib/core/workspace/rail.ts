/** Pure. */
/** So most later drags write one board, not the whole list. */
export const RAIL_GAP = 1024;

/** A folder (by key), Boards (null), or a group a board can't be dropped in. */
export function groupTarget(bodyId: string | null | undefined): { folder: string | null } | null {
  const m = /-group-(.+)$/.exec(bodyId ?? "");
  if (!m) return null;
  if (m[1] === "boards") return { folder: null };
  return m[1]!.startsWith("folder-") ? { folder: m[1]!.slice("folder-".length) } : null;
}

/**
 * `order` is the group's boards in their new order (the dragged one at `at`). The dragged board alone
 * takes a place between its neighbours when they have room; otherwise the whole group is numbered afresh,
 * RAIL_GAP apart.
 */
export function placements(order: ReadonlyArray<{ key: string; position: number | null }>, at: number): Array<{ key: string; position: number }> {
  const before = order[at - 1], after = order[at + 1], moved = order[at]!;
  const placed = order.every((b, i) => i === at || b.position !== null);
  if (placed) {
    const lo = before?.position ?? null, hi = after?.position ?? null;
    const pos = lo === null && hi === null ? RAIL_GAP : lo === null ? hi! - RAIL_GAP : hi === null ? lo + RAIL_GAP : hi - lo > 1 ? Math.floor((lo + hi) / 2) : null;
    if (pos !== null) return moved.position === pos ? [] : [{ key: moved.key, position: pos }];
  }
  return order.map((b, i) => ({ key: b.key, position: (i + 1) * RAIL_GAP })).filter((p, i) => order[i]!.position !== p.position);
}
