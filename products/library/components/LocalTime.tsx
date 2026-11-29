"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { formatDate, formatDateTime } from "@codefox/shared/format";

/**
 * An exact time in the reader's own time zone, which only the browser knows. The server renders it in
 * UTC, saying so; the browser's first render (hydration) draws exactly that, and the next draws the
 * reader's own (useSyncExternalStore's server snapshot), so nothing mismatches. A relative time ("2
 * days ago") is the same everywhere, so it stays on the server, and `ExactTitle` puts the exact one
 * on its hover.
 */

const never = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The reader's time zone in the browser, and null on the server and while hydrating. */
export function useReaderZone(): string | null {
  return useSyncExternalStore(never, browserZone, () => null);
}

/** "10 Sept 2026, 14:05" in `zone`; without one (the server), in UTC and labelled. A date alone is never labelled. */
export function exactTime(at: Date | string, zone: string | null, dateOnly = false): string {
  if (dateOnly) return formatDate(at, { timeZone: zone ?? "UTC" });
  return zone ? formatDateTime(at, { timeZone: zone }) : `${formatDateTime(at, { timeZone: "UTC" })} UTC`;
}

const iso = (at: Date | string) => new Date(at).toISOString();

/** An exact time, or with `dateOnly` its day, as text in the reader's zone. */
export function LocalTime({ at, dateOnly = false }: { at: Date | string; dateOnly?: boolean }) {
  const zone = useReaderZone();
  return <time dateTime={iso(at)}>{exactTime(at, zone, dateOnly)}</time>;
}

/** Text (a relative time, rendered on the server) whose hover is the exact time in the reader's zone. */
export function ExactTitle({ at, children, className }: { at: Date | string; children: ReactNode; className?: string }) {
  const zone = useReaderZone();
  return (
    <time dateTime={iso(at)} title={exactTime(at, zone)} className={className}>
      {children}
    </time>
  );
}

/** A day as the canon's lists write it, "31 Jul" (with its year when it is not this year's), in the reader's zone. */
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

/** "Mon 2 Nov, 11:35" in the reader's zone: how fresh a screen's figures are (den canon v9, 4.4's scope line). */
export function AsOf({ at }: { at: Date | string }) {
  const zone = useReaderZone();
  const text = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone ?? "UTC" }).format(new Date(at));
  return <time dateTime={iso(at)}>{zone ? text : `${text} UTC`}</time>;
}
