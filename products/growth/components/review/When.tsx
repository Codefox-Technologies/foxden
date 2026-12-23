"use client";

import { useSyncExternalStore } from "react";
import { clockTime, timeZoneLabel } from "@codefox/shared/format";
import { localTimeText } from "@/packages/brand/react/LocalTime";
import { localDay } from "@/lib/time/zones";

const noop = () => () => {};

/** "Today, 12:00", "Tomorrow, 09:00", "Mon 7 Dec, 15:00", with the year when it is not this one. */
export function whenWords(at: Date, now: Date, timeZone?: string): string {
  const zone = timeZoneLabel(timeZone);
  const day = localDay(at, zone);
  const today = localDay(now, zone);
  const time = clockTime(at, { timeZone });
  if (day === today) return `Today, ${time}`;
  if (day === localDay(now, zone, 1)) return `Tomorrow, ${time}`;
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  const date = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }), timeZone }).format(at).replace(",", "");
  return `${date}, ${time}`;
}

/** The server renders it in UTC and the device puts its own zone in after hydration. */
export function When({ at }: { at: Date | string }) {
  const device = useSyncExternalStore(noop, () => true, () => false);
  const date = new Date(at);
  const zone = device ? timeZoneLabel() : "UTC";
  const exact = localTimeText(date, "datetime", zone);
  return (
    <time dateTime={date.toISOString()} title={exact}>
      {whenWords(date, new Date(), zone)}
    </time>
  );
}
