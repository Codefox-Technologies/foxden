"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { formatDate, formatDateTime } from "@codefox/shared/format";

/**
 * The server renders UTC, and the browser's first render draws exactly that before the reader's own zone,
 * so hydration never mismatches.
 */

const never = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function useReaderZone(): string | null {
  return useSyncExternalStore(never, browserZone, () => null);
}

/** Without a zone (the server), in UTC and labelled. A date alone is never labelled. */
function exactTime(at: Date | string, zone: string | null, dateOnly = false): string {
  if (dateOnly) return formatDate(at, { timeZone: zone ?? "UTC" });
  return zone ? formatDateTime(at, { timeZone: zone }) : `${formatDateTime(at, { timeZone: "UTC" })} UTC`;
}

const iso = (at: Date | string) => new Date(at).toISOString();

export function LocalTime({ at, dateOnly = false }: { at: Date | string; dateOnly?: boolean }) {
  const zone = useReaderZone();
  return <time dateTime={iso(at)}>{exactTime(at, zone, dateOnly)}</time>;
}

export function ExactTitle({ at, children, className }: { at: Date | string; children: ReactNode; className?: string }) {
  const zone = useReaderZone();
  return (
    <time dateTime={iso(at)} title={exactTime(at, zone)} className={className}>
      {children}
    </time>
  );
}

/** "31 Jul", with its year when it is not this year's, in the reader's zone. */
export function DayMonth({ at }: { at: Date | string }) {
  const zone = useReaderZone() ?? "UTC";
  const d = new Date(at);
  const year = (x: Date) => new Intl.DateTimeFormat("en-GB", { year: "numeric", timeZone: zone }).format(x);
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", timeZone: zone, ...(year(d) === year(new Date()) ? {} : { year: "numeric" }) };
  return (
    <time dateTime={iso(at)} title={exactTime(at, zone === "UTC" ? null : zone)}>
      {new Intl.DateTimeFormat("en-GB", opts).format(d)}
    </time>
  );
}
