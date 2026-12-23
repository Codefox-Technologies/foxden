"use client";
import { useEffect, useRef } from "react";

/**
 * Calls `onLeft` when the open meeting drops out of this person's list, which is the server's own answer to
 * "may I see it". Only a meeting that was on screen counts: one the list has not got yet is decided by its
 * detail read.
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
