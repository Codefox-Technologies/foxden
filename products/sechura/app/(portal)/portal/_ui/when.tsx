"use client";

import { useEffect, useState } from "react";
import { formatDate, formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";

/**
 * A date-only value is never moved by a zone. The first paint is UTC on both sides, so hydration does not
 * flicker; the browser then draws an instant in the viewer's zone.
 */
export function When({ iso, withTime = false, end, relative = false, prefix }: { iso: string; withTime?: boolean; end?: string; relative?: boolean; prefix?: string }) {
  const dateOnly = !withTime && !relative;
  const at = dateOnly ? `${iso.slice(0, 10)}T00:00:00Z` : iso;
  const fmt = (zone?: string) => {
    if (relative) return zone === undefined ? formatDateTime(at, { timeZone: "UTC" }) : formatRelativeTime(at, { dateAfterDays: 6 });
    const one = (x: string) => (dateOnly ? formatDate(`${x.slice(0, 10)}T00:00:00Z`, { timeZone: "UTC" }) : formatDateTime(x, { timeZone: zone ?? "UTC" }));
    return end ? `${one(at)} to ${one(end)}` : one(at);
  };
  const [text, setText] = useState(() => fmt());
  useEffect(() => {
    setText(fmt(Intl.DateTimeFormat().resolvedOptions().timeZone));
    if (!relative) return;
    const t = setInterval(() => setText(fmt(Intl.DateTimeFormat().resolvedOptions().timeZone)), 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iso, end, withTime, relative]);
  return <time dateTime={iso} title={formatDateTime(at, { timeZone: "UTC" }) + " UTC"} suppressHydrationWarning>{prefix}{text}</time>;
}

/** Days are the viewer's calendar days. */
export function Due({ iso }: { iso: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  if (now === null) return <span suppressHydrationWarning>Due <When iso={iso} withTime /></span>;
  const ms = new Date(iso).getTime() - now;
  // Midnight to midnight in the viewer's zone: 13 hours late this morning is still today, not "1 day overdue".
  const midnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const days = Math.round((midnight(new Date(iso).getTime()) - midnight(now)) / 86_400_000);
  const cls = ms < 0 ? "px-late" : days <= 2 ? "px-soon" : undefined;
  const text = ms < 0 ? (days === 0 ? "Due today" : `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} overdue`)
    : days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : `Due in ${days} days`;
  return <span className={cls} title={formatDateTime(iso)}>{text}</span>;
}
