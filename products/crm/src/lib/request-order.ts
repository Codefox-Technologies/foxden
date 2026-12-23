/**
 * Only the latest answer is used: `begin` makes every earlier request stale, and a late answer counts only
 * while `isLatest` holds for it.
 */
export function requestOrder() {
  let latest = 0;
  return { begin: () => ++latest, isLatest: (id: number) => id === latest };
}
