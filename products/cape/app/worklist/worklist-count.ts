"use client";

import { useSyncExternalStore } from "react";

/**
 * How many worklist items are still open, for the rail's Worklist count (design pass Phase 7). Whichever worklist is
 * mounted publishes it — the console's own list, the Worklist page's, or the softphone's hidden one on every other page
 * (`Softphone.tsx`) — so the rail reads one value wherever the agent is. `null`: not known (not read yet, or the read
 * failed), and the rail then shows no count rather than a stale one.
 */
let current: number | null = null;
const listeners = new Set<() => void>();

export function publishWorklistCount(next: number | null) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useWorklistCount(): number | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => null);
}
