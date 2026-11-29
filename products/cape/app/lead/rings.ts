/**
 * The Team board's arithmetic: how long an agent has been in a state, and which cards a poll changed (each flashes
 * once). Pure, so the browser and the unit tests read the same rule.
 */
/** Whole seconds since `since`, never negative (a server clock a little ahead of this one); null when it can't be read. */
export function secondsIn(since: string, now: number): number | null {
  const at = Date.parse(since);
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 1000)) : null;
}

/** The agents whose state or line a poll changed. Nothing on the first read, and nothing for an agent who just appeared. */
export function changedAgents(before: readonly { userId: string; state: string; lineLabel?: string | null }[] | null,
  after: readonly { userId: string; state: string; lineLabel?: string | null }[]): Set<string> {
  const changed = new Set<string>();
  if (!before) return changed;
  const was = new Map(before.map(a => [a.userId, a]));
  for (const a of after) {
    const old = was.get(a.userId);
    if (old && (old.state !== a.state || (old.lineLabel ?? null) !== (a.lineLabel ?? null))) changed.add(a.userId);
  }
  return changed;
}
