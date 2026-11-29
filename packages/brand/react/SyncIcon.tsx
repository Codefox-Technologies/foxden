"use client";

import { useState, type ReactNode } from "react";

/** SyncState's mark, as a client island so Frame.tsx stays server-renderable. It remembers the tone it
 * last drew and marks the one change worth acknowledging, saving to saved, so the check draws then and
 * never on load. The first render is the plain mark, so the server markup is unchanged. */
export function SyncIcon({ tone, draws, children }: {
  /** The state the mark stands for. */
  tone: "saved" | "busy" | "live" | "error";
  /** Whether the mark is SyncState's own check, which knows how to draw itself in. */
  draws: boolean;
  /** The mark: the state icon, the saving spinner or the caller's own icon. */
  children: ReactNode;
}) {
  const [last, setLast] = useState(tone);
  const [settled, setSettled] = useState(false);
  if (tone !== last) {
    setLast(tone);
    setSettled(last === "busy" && tone === "saved");
  }
  return <span className="fx-sync-icon" aria-hidden="true" data-settled={draws && settled || undefined}>{children}</span>;
}
