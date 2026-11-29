"use client";

import { useState } from "react";
import { CardBody } from "@brand/react/Card";
import { Card } from "@brand/react/controls";
import { TimeAxis } from "@brand/react/Now";
import { commitmentsRunway } from "@/lib/commitments";
import type { Meeting } from "@/lib/types";

const NOW_DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });

/**
 * The commitments runway (den canon §8, lib/commitments.ts): the days this
 * meeting's summary names, a lane per party, with the calendar's coming
 * meetings with the same people above them. Drawn only once an action item
 * has a day.
 */
export function CommitmentsCard({
  meeting,
  meetings,
  viewerEmail,
}: {
  meeting: Meeting;
  meetings: readonly Meeting[];
  viewerEmail?: string | null;
}) {
  // Read once, so the runway holds still while the page is open.
  const [now] = useState(() => Date.now());
  const runway = commitmentsRunway(meeting, meetings, now, viewerEmail);
  if (!runway) return null;
  return (
    <Card
      title="Commitments"
      count={runway.count}
      aside="dates from the summary and your calendar"
    >
      <CardBody>
        <TimeAxis
          label="Commitments by date"
          settle
          span={runway.span}
          now={now}
          nowLabel={`now · ${NOW_DAY.format(now)}`}
          lanes={runway.lanes}
        />
      </CardBody>
    </Card>
  );
}
