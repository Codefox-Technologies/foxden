"use client";
import { useCallback, useEffect, useState } from "react";

/**
 * The route applies the same visibility rule as the transcript. Off, or a failed fetch, gives an empty list:
 * the text as heard.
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

  // The route answers with the full applied list, which this adopts.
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
