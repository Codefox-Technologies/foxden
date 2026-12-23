"use client";
import { useEffect, useMemo, useState } from "react";
import { glossaryMatcher, type GlossaryEntry } from "@/lib/glossary";

/**
 * Changes only the view: the stored transcript keeps what was heard. A failed fetch means no glossary. Caches
 * are keyed by meeting, so meeting A is never spelled with meeting B's people.
 */

const pending = new Map<string, Promise<GlossaryEntry[]>>();

function loadGlossary(meetingId: string | undefined): Promise<GlossaryEntry[]> {
  const key = meetingId ?? "";
  let p = pending.get(key);
  p ??= fetch(meetingId ? `/api/settings/glossary?meetingId=${encodeURIComponent(meetingId)}` : "/api/settings/glossary", {
    cache: "no-store",
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { entries?: GlossaryEntry[] } | null) => (Array.isArray(d?.entries) ? d.entries : []))
    .catch(() => []);
  pending.set(key, p);
  return p;
}

/** The next page that asks sees an edit made in Settings. */
export function invalidateGlossary(): void {
  pending.clear();
}

const identity = (text: string) => text;

export function useGlossaryFix(meetingId?: string): (text: string) => string {
  const [entries, setEntries] = useState<GlossaryEntry[]>([]);
  useEffect(() => {
    let live = true;
    void loadGlossary(meetingId).then((e) => {
      if (live) setEntries(e);
    });
    return () => {
      live = false;
    };
  }, [meetingId]);
  return useMemo(() => {
    const m = glossaryMatcher(entries);
    return m ? (text: string) => m.fix(text) : identity;
  }, [entries]);
}
