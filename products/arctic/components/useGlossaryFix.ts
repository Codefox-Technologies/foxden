"use client";
import { useEffect, useMemo, useState } from "react";
import { glossaryMatcher, type GlossaryEntry } from "@/lib/glossary";

/**
 * The org glossary's spelling pass for the transcript on screen
 * (lib/glossary.ts). The stored transcript keeps what was heard; this is the
 * view of it. One fetch per page load, shared by every pane that asks; a
 * failed fetch (or a signed-out share view) is no glossary, the text as heard.
 *
 * With a meeting id the fetch asks for that meeting's derived terms too
 * (`?meetingId=`, lib/meeting-terms.ts), so the pass knows the people on THIS
 * meeting; caches are keyed by it, so a page for meeting A never spells with
 * meeting B's roster.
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

/** Forget the cached lists, so the next page that asks sees an edit made in Settings. */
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
