"use client";
import { useEffect, useRef } from "react";

/**
 * Calls `onLeft` when the open meeting drops out of this person's list while
 * its address still names it: made private, unshared or deleted by someone
 * else, and taken away by any writer (the 30s reconcile, the realtime
 * stream). The list is the server's visibility answer, the same one every
 * meeting route gives as a 404, so leaving it means "not yours to see".
 *
 * Only a meeting that was on screen counts: opening an id the list has not
 * got yet (the bell, the palette) is decided by its detail read instead.
 */
export function useOpenMeetingLeft(selectedId: string | null, shown: boolean, onLeft: () => void): void {
  const shownId = useRef<string | null>(null);
  const latest = useRef(onLeft);
  latest.current = onLeft;
  useEffect(() => {
    if (shown && selectedId) {
      shownId.current = selectedId;
      return;
    }
    if (selectedId && shownId.current === selectedId) latest.current();
    shownId.current = null;
  }, [selectedId, shown]);
}
