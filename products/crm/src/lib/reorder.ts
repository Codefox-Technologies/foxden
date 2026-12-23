/**
 * Pure and client-safe, so the drag hook and the services that store an order agree. A screen sends one
 * move as "this row now goes after that one" (`moveAfter`), which stays true when somebody else has
 * reordered the list meanwhile; a list of positions would undo their change.
 */

/** Out of range or equal: an unchanged copy. */
export function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const inRange = (i: number) => Number.isInteger(i) && i >= 0 && i < next.length;
  if (from === to || !inRange(from) || !inRange(to)) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * To the front when `afterKey` is null. A key or anchor that is not in the list, or a key asked to follow
 * itself, leaves an unchanged copy.
 */
export function moveAfter<T>(list: readonly T[], key: T, afterKey: T | null): T[] {
  const from = list.indexOf(key);
  const anchor = afterKey === null ? -1 : list.indexOf(afterKey);
  if (from < 0 || key === afterKey || (afterKey !== null && anchor < 0)) return [...list];
  return move(list, from, anchor < from ? anchor + 1 : anchor);
}

/** The item just before it, or null when it went first: the `afterKey` that `moveAfter` replays. */
export function anchorBefore<T>(list: readonly T[], index: number): T | null {
  return list[index - 1] ?? null;
}

/** The one before it, else the one after. Null when it stands alone or is not there. */
export function neighbour<T>(list: readonly T[], key: T): T | null {
  const at = list.indexOf(key);
  return at < 0 ? null : (list[at - 1] ?? list[at + 1] ?? null);
}

/**
 * As far as it gets before a locked item stops it. Nothing passes a locked item, and a locked item does
 * not move at all.
 */
export function reach(locked: readonly boolean[], from: number, to: number): number {
  if (locked[from]) return from;
  const step = to > from ? 1 : -1;
  let at = from;
  while (at !== to && at + step >= 0 && at + step < locked.length && !locked[at + step]) at += step;
  return at;
}
