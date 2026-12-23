/**
 * Which of an organisation's many companies, people or spaces a rail group shows (canon 4.2); the rest are on the
 * group's collection page and in the palette. Pinned first, then the most recently used, up to the cap, then the
 * list's own order, so a new person still sees a group. The current thing is always shown, even past the cap.
 */

/** About six fit a 900px-high screen at the canon screens' rail density. */
export const THINGS_CAP = 6;

export type ThingOrder = {
  /** Hrefs the person pinned, in their order. */
  pinned?: readonly string[];
  /** Hrefs most recently used first. */
  recent?: readonly string[];
  /** The href of the page open now, shown whatever the cap. */
  current?: string | null;
  /** How many rows before the All row; the group's own setting. */
  cap?: number;
};

/** The rows the rail draws, in order, and the rest. */
export function capThings<T extends { href: string }>(things: readonly T[], { pinned = [], recent = [], current = null, cap = THINGS_CAP }: ThingOrder = {}): { shown: T[]; hidden: T[] } {
  const byHref = new Map(things.map((thing) => [thing.href, thing]));
  const shown: T[] = [];
  const add = (href: string) => {
    const thing = byHref.get(href);
    if (thing && !shown.includes(thing)) shown.push(thing);
  };
  for (const href of pinned) add(href);
  for (const href of recent) if (shown.length < cap) add(href);
  for (const thing of things) if (shown.length < cap) add(thing.href);
  if (current) add(current);
  return { shown, hidden: things.filter((thing) => !shown.includes(thing)) };
}
