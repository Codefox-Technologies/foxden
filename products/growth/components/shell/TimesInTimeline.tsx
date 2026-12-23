"use client";

import type { ReactNode } from "react";
import { ReaderTimeline, type ReaderTimelineEvent } from "@/packages/brand/react/ReaderTimeline";

export type TimesInEvent = ReaderTimelineEvent;

/**
 * The library's ReaderTimeline hands its Timeline the device's zone after hydration (UTC on the server)
 * and takes the events as data, since a TimelineEvent drawn on the server reaches a client part already
 * rendered. The zone is said once a page.
 */
export function TimesInTimeline({
  events,
  filters,
  empty,
  groupBy = "none",
  timeZone,
  zone = true,
}: {
  events: readonly TimesInEvent[];
  filters?: ReactNode;
  empty?: ReactNode;
  groupBy?: "day" | "none";
  /** A zone the table states its times in (a mail's own, a report period's); omitted, the reader's own. */
  timeZone?: string;
  /** False where an earlier timeline on the page has said its zone. */
  zone?: boolean;
}) {
  return (
    <ReaderTimeline
      order="descending"
      groupBy={groupBy}
      timeFormat={groupBy === "day" ? "time" : "datetime"}
      filters={filters}
      empty={empty}
      words={{ timesIn: (z: string) => `Times are in ${z}.` }}
      events={events}
      timeZone={timeZone}
      zone={zone && groupBy === "day" ? "heading" : zone}
    />
  );
}
