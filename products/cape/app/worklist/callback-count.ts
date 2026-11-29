"use client";

import { useSyncExternalStore } from "react";

/**
 * Plan 03 P5: how many callbacks are due for this agent now (her own and the team's) — the Callbacks tab's badge, and
 * with the open worklist items the rail's Worklist count and the console's status chip. Published by whichever
 * callbacks reader is mounted (the console's, the Worklist page's, or the softphone's hidden one elsewhere), so the
 * rail reads one value wherever the agent is. `null`: not known (not read yet, or the read failed).
 */
let current: number | null = null;
const listeners = new Set<() => void>();

export function publishCallbackCount(next: number | null) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useCallbackCount(): number | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => null);
}
