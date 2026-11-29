/**
 * What moving one item of a hand-ordered list means: lead sources, lead
 * stages, pipeline stages, dashboard widgets.
 *
 * Pure, and client-safe, so the drag hook (`components/sortable.tsx`) and the
 * services that store an order agree on it, and it is tested here rather than
 * in a browser. A screen sends one move as "this row now goes after that one"
 * (`moveAfter`), which stays true when somebody else has reordered the list in
 * the meantime; a list of positions would undo their change.
 */

/** `list` with the item at `from` moved to `to`. Out of range or equal: an unchanged copy. */
export function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const inRange = (i: number) => Number.isInteger(i) && i >= 0 && i < next.length;
  if (from === to || !inRange(from) || !inRange(to)) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * `list` with `key` moved to just after `afterKey`, or to the front when
 * `afterKey` is null. A key or anchor that is not in the list, or a key asked
 * to follow itself, leaves an unchanged copy.
 */
export function moveAfter<T>(list: readonly T[], key: T, afterKey: T | null): T[] {
  const from = list.indexOf(key);
  const anchor = afterKey === null ? -1 : list.indexOf(afterKey);
  if (from < 0 || key === afterKey || (afterKey !== null && anchor < 0)) return [...list];
  return move(list, from, anchor < from ? anchor + 1 : anchor);
}

/**
 * What the item at `index` of a reordered list is saved as following: the
 * item just before it, or null when it went first. It is the `afterKey` that
 * `moveAfter` replays, so the order stored is the order that was shown.
 */
export function anchorBefore<T>(list: readonly T[], index: number): T | null {
  return list[index - 1] ?? null;
}

/**
 * The item beside `key` that would most naturally take over from it: the one
 * before it, else the one after. Null when it stands alone or is not there.
 */
export function neighbour<T>(list: readonly T[], key: T): T | null {
  const at = list.indexOf(key);
  return at < 0 ? null : (list[at - 1] ?? list[at + 1] ?? null);
}

/**
 * Where the item at `from`, heading for `to`, can land: as far as it gets
 * before a locked item stops it. Nothing passes a locked item (Won and Lost
 * close a pipeline, New and the meeting stages bound the lead stages a
 * business adds), and a locked item does not move at all.
 */
export function reach(locked: readonly boolean[], from: number, to: number): number {
  if (locked[from]) return from;
  const step = to > from ? 1 : -1;
  let at = from;
  while (at !== to && at + step >= 0 && at + step < locked.length && !locked[at + step]) at += step;
  return at;
}
