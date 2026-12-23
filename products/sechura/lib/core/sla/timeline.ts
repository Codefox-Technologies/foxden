import { addBusinessMs, businessMsBetween, type BusinessCalendar } from "@codefox/shared/calendar/business-time.ts";

/**
 * Pure. Deadlines are recomputed from segments and the calendar on every state change, never accumulated
 * as a counter. Elapsed time is the business time inside running segments after the target's epoch (its
 * start, or last reopen). With no open segment and the threshold not reached, there is no deadline: the
 * clock is paused.
 */
export interface Segment {
  start: Date;
  /** null: the open (running) segment */
  end: Date | null;
}

/** Null if `targetMs` hasn't accrued and nothing is running. Segments are in start order and never overlap. */
export function reachedAt(cal: BusinessCalendar, segments: readonly Segment[], epoch: Date, targetMs: number): Date | null {
  let acc = 0;
  for (const s of segments) {
    const start = new Date(Math.max(s.start.getTime(), epoch.getTime()));
    if (s.end && s.end.getTime() <= start.getTime()) continue;
    if (!s.end) return addBusinessMs(cal, start, targetMs - acc);
    const len = businessMsBetween(cal, start, s.end);
    if (acc + len >= targetMs) return addBusinessMs(cal, start, targetMs - acc);
    acc += len;
  }
  return null;
}
