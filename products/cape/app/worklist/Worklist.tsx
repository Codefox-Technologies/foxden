"use client";

import { useEffect } from "react";
import { useWorklist } from "./useWorklist";
import { publishWorklistCount } from "./worklist-count";
import { useCallbacks } from "./useCallbacks";

/** Draws nothing: it publishes the counts, so the rail and the Phone page stay fresh on every page but Follow-ups. */
export default function Worklist({ userId, onCount }: { userId: string; onCount?: (count: number | null) => void }) {
  return <Readers userId={userId} onCount={onCount} />;
}

function Readers({ userId, onCount }: { userId: string; onCount?: (count: number | null) => void }) {
  const { items, error } = useWorklist(userId, false);
  useCallbacks();
  const count = items ? items.length : null;
  useEffect(() => {
    onCount?.(error ? null : count);
    publishWorklistCount(error ? null : items);
  }, [count, items, error, onCount]);
  return null;
}
