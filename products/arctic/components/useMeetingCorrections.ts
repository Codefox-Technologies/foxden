"use client";
import { useCallback, useEffect, useState } from "react";

/**
 * The meeting's stored transcript corrections (ARC-162), as the transcript
 * pane consumes them: one fetch per mount of the GET route
 * (`/api/meetings/[id]/corrections`, the same visibility rule as the
 * transcript read), only the `applied` rows kept, and an `undo` that calls
 * the POST route and adopts the applied list it answers with, so the
 * composed view re-renders to the original text.
 *
 * With the feature off the route answers an empty list rather than an error,
 * so the hook yields nothing and the pane renders exactly as it did before
 * this layer existed. A failed fetch is the same: the text as heard.
 */

export interface ViewCorrection {
  id: string;
  segId: string;
  original: string;
  replacement: string;
}

interface WireCorrection {
  id?: unknown;
  segId?: unknown;
  original?: unknown;
  replacement?: unknown;
  status?: unknown;
}

function appliedOf(d: { enabled?: unknown; corrections?: WireCorrection[] } | null): ViewCorrection[] {
  const rows = Array.isArray(d?.corrections) ? d!.corrections : [];
  const out: ViewCorrection[] = [];
  for (const c of rows) {
    if (
      typeof c?.id === "string" &&
      typeof c?.segId === "string" &&
      typeof c?.original === "string" &&
      typeof c?.replacement === "string" &&
      c.status === "applied"
    ) {
      out.push({ id: c.id, segId: c.segId, original: c.original, replacement: c.replacement });
    }
  }
  return out;
}

async function loadCorrections(meetingId: string): Promise<ViewCorrection[]> {
  const res = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/corrections`, { cache: "no-store" }).catch(
    () => null,
  );
  if (!res || !res.ok) return [];
  return appliedOf((await res.json().catch(() => null)) as Parameters<typeof appliedOf>[0] | null);
}

export function useMeetingCorrections(
  meetingId: string,
): { corrections: ViewCorrection[]; undo: (correctionId: string) => Promise<boolean> } {
  const [corrections, setCorrections] = useState<ViewCorrection[]>([]);

  useEffect(() => {
    let alive = true;
    setCorrections([]);
    void loadCorrections(meetingId).then((rows) => {
      if (alive) setCorrections(rows);
    });
    return () => {
      alive = false;
    };
  }, [meetingId]);

  // The route answers with the full applied list, which this adopts: one
  // undo is one state write, and the composed view rebuilds from it.
  const undo = useCallback(
    async (correctionId: string): Promise<boolean> => {
      const res = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/corrections`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ correctionId }),
      }).catch(() => null);
      if (!res || !res.ok) return false;
      const d = (await res.json().catch(() => null)) as { applied?: WireCorrection[] } | null;
      setCorrections(appliedOf({ corrections: d?.applied }));
      return true;
    },
    [meetingId],
  );

  return { corrections, undo };
}
