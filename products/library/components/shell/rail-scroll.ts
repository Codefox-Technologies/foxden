/**
 * The sections scroll under the nav's pinned rows (space.css), so what brings a row into view measures
 * from the foot of what is pinned there.
 */
export const RAIL_SCROLLER = ".fx-rail-nav";

export function pinnedTop(scroller: HTMLElement): number {
  const fixed = scroller.querySelector<HTMLElement>(":scope > .fx-rail-group:first-child:not([data-rail-section])");
  // On a short window the fixed rows scroll away with the sections (space.css), so nothing is pinned above them.
  return fixed && getComputedStyle(fixed).position === "sticky" ? fixed.offsetHeight : 0;
}

export function pinnedBottom(scroller: HTMLElement): number {
  const top = scroller.getBoundingClientRect().top + pinnedTop(scroller);
  return [...scroller.querySelectorAll<HTMLElement>('.lib-tree-head, .lib-tree-space[aria-expanded="true"]')]
    .map((el) => el.getBoundingClientRect())
    .filter((b) => b.top <= top + 96)
    .reduce((bottom, b) => Math.max(bottom, b.bottom), top);
}
