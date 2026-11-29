/**
 * The order of a run of requests, so only the latest one's answer is used
 * (Corwin: the card builder's preview "flashes" as selects change).
 * `begin` starts one and makes every earlier one stale; an answer that lands
 * late is used only while `isLatest` still holds for it.
 */
export function requestOrder() {
  let latest = 0;
  return { begin: () => ++latest, isLatest: (id: number) => id === latest };
}
