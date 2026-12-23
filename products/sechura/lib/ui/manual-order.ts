import type { Place } from "@/lib/core/records/rank";

/** No DOM, no drag library. */
type Item = { id: string };

/** `list` doesn't hold the dropped item; null in an empty list. */
export function placeAt(list: readonly Item[], at: number): Place | null {
  if (!list.length) return null;
  return at < list.length ? { before: list[Math.max(0, at)]!.id } : { after: list[list.length - 1]!.id };
}

/** Null at that end, or when it isn't there. */
export function stepPlace(list: readonly Item[], id: string, dir: -1 | 1): Place | null {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const next = list[i + dir];
  return next ? (dir < 0 ? { before: next.id } : { after: next.id }) : null;
}

/** Taken from wherever it stood. An anchor not in the list puts it last. */
export function placeIn<T extends Item>(list: readonly T[], item: T, place: Place): T[] {
  const rest = list.filter((x) => x.id !== item.id);
  let at = rest.length;
  if ("to" in place) at = place.to === "top" ? 0 : rest.length;
  else {
    const anchor = rest.findIndex((x) => x.id === ("before" in place ? place.before : place.after));
    if (anchor >= 0) at = "before" in place ? anchor : anchor + 1;
  }
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** Whether `list` already shows `id` where `place` puts it. */
export function holds(list: readonly Item[], id: string, place: Place | null): boolean {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return false;
  if (!place) return true;
  if ("to" in place) return place.to === "top" ? i === 0 : i === list.length - 1;
  return "before" in place ? list[i + 1]?.id === place.before : list[i - 1]?.id === place.after;
}
