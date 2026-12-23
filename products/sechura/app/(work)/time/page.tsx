import { EmptyState } from "@/packages/brand/react/feedback";
import { PageHead } from "@/components/shell/PageHead";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Timer } from "lucide-react";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { loadMyWeek } from "@/lib/ui/time";
import { todayIn } from "@/lib/core/query/list";
import { startOfWeek } from "@/lib/core/workspace/clock";
import { clockTime, formatDate, formatDateTime, formatDuration } from "@codefox/shared/format/index.ts";
import { ICON } from "@/components/ui/icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "My time" };

const hm = (s: number) => formatDuration(s, { minutes: true });
const soFar = (startedAt: Date | string) => hm(Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000)));
const day = (date: string, part: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...part, timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));

/**
 * Only records the viewer can read appear or count. Days are in the workspace's timezone, and the week starts
 * on its first day.
 */
export default async function MyTimePage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const actor = await requirePageActor("/time");
  const { week: asked } = await searchParams;
  let week;
  try {
    week = await withReadSnapshot((tx) => loadMyWeek(tx, actor, asked));
  } catch (e) {
    if (!isDomainError(e) || e.code !== "validation") throw e;
    week = await withReadSnapshot((tx) => loadMyWeek(tx, actor));
  }
  const tz = { timeZone: week.timezone };
  const today = todayIn(week.timezone);
  const thisWeek = startOfWeek(today, week.firstDay) === week.weekStart;
  const last = week.days[week.days.length - 1]?.date ?? week.weekStart;
  const range = `${day(week.weekStart, { day: "numeric", month: "short" })} to ${day(last, { day: "numeric", month: "short", year: "numeric" })}`;

  return (
    <div className="wl-page sx-mytime" data-testid="my-time">
      <PageHead title="My time" description={week.totalS > 0
              ? <><strong>{hm(week.totalS)} logged</strong>, {hm(week.billableS)} billable, {thisWeek ? "this week" : `in the week of ${formatDate(`${week.weekStart}T12:00:00Z`, tz)}`}.</>
              : <>Nothing logged {thisWeek ? "this week" : "that week"}. Start a timer from the Time field on any record.</>} />
      <div className="sx-page-tools" role="toolbar" aria-label="Week">
        <nav className="sx-wk-nav" aria-label="Weeks">
          <Link className="sx-icon-btn" href={`/time?week=${week.prev}`} aria-label="Previous week" title="Previous week"><ChevronLeft {...ICON} aria-hidden /></Link>
          <Link className="sx-icon-btn" href={`/time?week=${week.next}`} aria-label="Next week" title="Next week"><ChevronRight {...ICON} aria-hidden /></Link>
        </nav>
        <span className="sx-wk-range">{range}</span>
        {!thisWeek && <Link className="fx-btn fx-btn-sm" href="/time">This week</Link>}
      </div>

      {week.running.length > 0 && (
        <section className="sx-pane" aria-label="Running timers">
          <header className="sx-pane-head"><h2 className="sx-pane-title">Running now</h2></header>
          <ul className="sx-rows">
            {week.running.map((e) => (
              <li key={e.id}>
                <Link className="sx-row" href={`/records/${e.record.id}`} data-lead="">
                  <span className="sx-row-icon"><Timer {...ICON} aria-hidden /></span>
                  <span className="sx-row-main"><span className="sx-row-title"><span className="wl-mono wl-muted">{e.record.displayId}</span> {e.record.title}</span>
                    <span className="sx-row-meta">{soFar(e.startedAt)} so far, since {formatDateTime(e.startedAt, tz)}</span></span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ol className="sx-wk" aria-label="Days">
        {week.days.map((d) => (
          <li key={d.date} className="sx-wk-day" aria-label={d.date} data-today={d.date === today || undefined}>
            <header className="sx-wk-day-head">
              <span className="sx-wk-dow">{d.date === today ? "Today" : day(d.date, { weekday: "short" })}</span>
              <span className="sx-wk-date">{day(d.date, { day: "numeric", month: "short" })}</span>
              <span className="sx-wk-total" data-testid={`day-total-${d.date}`} data-zero={d.totalS === 0 || undefined}>{hm(d.totalS)}</span>
            </header>
            {d.entries.length ? (
              <ul className="sx-wk-entries">
                {d.entries.map((e) => (
                  <li key={e.id} className="sx-wk-entry" data-billable={e.billable || undefined}>
                    <span className="sx-wk-entry-line">
                      <strong>{e.running ? `Running, ${soFar(e.startedAt)}` : formatDuration(e.durationS!)}</strong>
                      <span className="wl-muted">{clockTime(e.startedAt, tz)}</span>
                    </span>
                    <Link href={`/records/${e.record.id}`} className="sx-wk-entry-title" title={`${e.record.displayId} ${e.record.title}`}>
                      <span className="wl-mono">{e.record.displayId}</span> {e.record.title}
                    </Link>
                    {(e.note || !e.billable) && (
                      <span className="sx-wk-entry-note">
                        {!e.billable && <span className="sx-wk-tag">Non-billable</span>}
                        {e.note && <span className="sx-wk-note" title={e.note}>{e.note}</span>}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>

      <section className="sx-pane" aria-labelledby="time-booked">
        <header className="sx-pane-head">
          <h2 id="time-booked" className="sx-pane-title">Booked {thisWeek ? "this" : "that"} week</h2>
          {week.bookings.length > 0 && <span className="sx-pane-count">{week.bookings.length}</span>}
        </header>
        {week.bookings.length ? (
          <ul className="sx-rows" aria-label="My bookings">
            {week.bookings.map((b) => (
              <li key={b.id}>
                <Link className="sx-row" href={`/records/${b.record.id}`}>
                  <span className="sx-row-main"><span className="sx-row-title"><span className="wl-mono wl-muted">{b.record.displayId}</span> {b.record.title}</span>
                    <span className="sx-row-meta">{formatDateTime(b.startsAt, tz)} to {(formatDate(b.startsAt, tz) === formatDate(b.endsAt, tz) ? clockTime : formatDateTime)(b.endsAt, tz)}</span></span>
                  {b.overlaps && <span className="sx-row-side"><span className="fx-chip fx-chip-warn">Double-booked</span></span>}
                </Link>
              </li>
            ))}
          </ul>
        ) : <EmptyState bare headingLevel={3} title="Nothing booked" hint="Bookings made on a record’s schedule show up here." />}
      </section>
    </div>
  );
}
