"use client";

import { useSyncExternalStore } from "react";

/** `null`: not read yet, or the read failed, and the rail then shows no count rather than a stale one. */
export type OpenCounts = { missed: number; voicemail: number };
let current: OpenCounts | null = null;
const listeners = new Set<() => void>();

/** The open items by kind (the Follow-ups tabs' own split), from the list a reader holds; null when its read failed. */
export function publishWorklistCount(items: ReadonlyArray<{ kind: "missed" | "voicemail" }> | null) {
  const next = items && { missed: items.filter(i => i.kind === "missed").length, voicemail: items.filter(i => i.kind === "voicemail").length };
  if (next === current || (next && current && next.missed === current.missed && next.voicemail === current.voicemail)) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useWorklistCounts(): OpenCounts | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => null);
}
