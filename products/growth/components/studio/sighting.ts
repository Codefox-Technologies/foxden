"use client";

import { type FormEvent, useCallback, useRef } from "react";
import { SIGHTING_FRESH_MS, sightingOf, type Sighting } from "@/lib/studio/sighting";

let last: { inbox: string; at: number } | null = null;

/**
 * With the person's Admin session: Admin records them at a suite screen, which reading material as them
 * needs (`lib/studio/sighting.ts`). At most once a minute.
 */
export async function sightAdmin(inbox: string): Promise<Sighting> {
  if (last && last.inbox === inbox && Date.now() - last.at < SIGHTING_FRESH_MS) return "seen";
  let status: number | null = null;
  try {
    status = (await fetch(`${inbox}?limit=1`, { credentials: "include", cache: "no-store" })).status;
  } catch {
    status = null;
  }
  const seen = sightingOf(status);
  if (seen === "seen") last = { inbox, at: Date.now() };
  return seen;
}

/**
 * So a Draft pressed straight after a break reads material as the person. No inbox (Admin not
 * connected): it sends as it is.
 */
export function useSeenFirst(inbox: string | null | undefined): (event: FormEvent<HTMLFormElement>) => void {
  const passing = useRef(false);
  return useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      if (!inbox || passing.current) {
        passing.current = false;
        return;
      }
      event.preventDefault();
      const form = event.currentTarget;
      const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
      void sightAdmin(inbox).finally(() => {
        passing.current = true;
        form.requestSubmit(submitter ?? undefined);
      });
    },
    [inbox],
  );
}
