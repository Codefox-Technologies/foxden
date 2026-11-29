/**
 * Library's sections scroll in the rail's nav (Rail's `groups`), under its fixed rows, which stay pinned at the nav's
 * top (space.css). What brings a section or a row into view measures from the foot of what is pinned there.
 */
export const RAIL_SCROLLER = ".fx-rail-nav";

/** How far down the scroller its pinned fixed rows reach, in px: where what the sections show begins. */
export function pinnedTop(scroller: HTMLElement): number {
  const fixed = scroller.querySelector<HTMLElement>(":scope > .fx-rail-group:first-child:not([data-rail-section])");
  // On a short window the fixed rows scroll away with the sections (space.css), so nothing is pinned above them.
  return fixed && getComputedStyle(fixed).position === "sticky" ? fixed.offsetHeight : 0;
}

/**
 * The foot of everything pinned at the scroller's top, on screen: the fixed rows, then the section heading and the
 * open space's row stuck under them.
 */
export function pinnedBottom(scroller: HTMLElement): number {
  const top = scroller.getBoundingClientRect().top + pinnedTop(scroller);
  return [...scroller.querySelectorAll<HTMLElement>('.lib-tree-head, .lib-tree-space[aria-expanded="true"]')]
    .map((el) => el.getBoundingClientRect())
    .filter((b) => b.top <= top + 96)
    .reduce((bottom, b) => Math.max(bottom, b.bottom), top);
}
