import Link from "next/link";
import { ArrowUpRight, CalendarCheck, CheckCheck, Percent, UserRoundX } from "lucide-react";
import { hrefWith } from "@codefox/shared/list/params";
import { datesIn, isWorkingDate } from "@/common/business-days";
import { Card, formatDate } from "@/components/ui";
import { businessTimeZone } from "@/config/env";
import { Num } from "./reports/viz";
import { Person } from "@brand/react/Avatar";
import type { SalesOverview } from "@/modules/reporting/sales-overview";
import { MEETINGS_NOTE } from "./overview-shared";
import { dateLocale } from "@/common/date-format";

const rate = (value: number | null) => value === null ? "Not available" : `${Math.round(value * 1000) / 10}%`;

/**
 * What the stretch before is called: "last month", "last week", "the working
 * day before" today, or "the 2 working days before" a custom range, counting
 * the dates' working days so far (`previousWindow`). Dates with none (a
 * weekend) are set against as many calendar days.
 */
export function previousName(range: string | undefined, period: { from: string; to: string }, now = new Date()): string {
  if (range === "month") return "last month";
  if (range === "week") return "last week";
  const worked = datesIn({ from: new Date(period.from), to: new Date(period.to) }, now).filter((date) => isWorkingDate(date)).length;
  if (worked) return worked === 1 ? "the working day before" : `the ${worked} working days before`;
  if (range === "today") return "yesterday";
  const days = Math.max(1, Math.round((Date.parse(period.to) - Date.parse(period.from)) / 86_400_000));
  return days === 1 ? "the day before" : `the ${days} days before`;
}

/** "3 more than last month", and whether that is good news. */
export function countChange(current: number, previous: number, against: string, moreIsGood = true) {
  const diff = current - previous;
  if (diff === 0) return { words: `Same as ${against}`, good: null };
  return { words: `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"} than ${against}`, good: diff > 0 === moreIsGood };
}

/** A show rate's change in percentage points; nothing to set it against while either period has no outcomes. */
export function rateChange(current: number | null, previous: number | null, against: string) {
  if (current === null || previous === null) return null;
  const points = Math.round((current - previous) * 1000) / 10;
  if (points === 0) return { words: `Same as ${against}`, good: null };
  return { words: `${Math.abs(points)} ${Math.abs(points) === 1 ? "point" : "points"} ${points > 0 ? "up on" : "down on"} ${against}`, good: points > 0 };
}

function UnrecordedMeeting({ row }: { row: SalesOverview["unrecordedMeetings"][number] }) {
  return <li className="text-xs">
    {row.href ? <Link href={`${row.href}#meetings`} className="inline-flex items-center gap-2 text-accent-700 hover:underline">
      <Person name={row.name} size="xs" />{row.at && <span>· {formatDate(row.at)}</span>}<ArrowUpRight size={14} aria-hidden />
    </Link> : <span>{row.name}{row.at && ` · ${formatDate(row.at)}`}</span>}
  </li>;
}

/**
 * Meetings dated in the range (Bastian: "meetings that are scheduled to
 * take place inside the selected date range ... The date that matters here is
 * the date of the meeting, not the date it was booked"): every one of them,
 * the ones still to come included, then how many sat and how many did not
 * happen, and the show rate. Each figure sits beside the same one for the
 * stretch before, which opens that stretch's meetings, as the figure opens its
 * own. Meetings booked in the dates, wherever they sit, are Outreach's line.
 */
export function MeetingsSection({ data, drillParams = {}, title = "Meetings", parts = ["toSit", "sat", "noShows", "showRate", "notMarked"] }: { data: SalesOverview; drillParams?: Record<string, string | undefined>; title?: string; parts?: string[] }) {
  const drillHref = (metric: string, previous?: boolean) => hrefWith("/overview/detail", { ...drillParams, metric, previous: previous ? "1" : undefined });
  const meeting = data.meetings, before = data.previousMeetings;
  // Whole on both sides, as `overviewWindow` takes the stretch before the meetings.
  const against = previousName(drillParams.range, meeting.period, new Date(meeting.period.to));
  const showRate = (r: { rate: number | null }) => r.rate === null ? null : rate(r.rate);
  const day = (iso: string) => new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", timeZone: businessTimeZone() }).format(new Date(iso));
  const first = day(meeting.period.from), last = day(new Date(Date.parse(meeting.period.to) - 1).toISOString());
  const dates = first === last ? first : `${first} to ${last}`;
  const waiting = meeting.notRecorded + meeting.upcoming;
  const attendance = [
    { part: "toSit", label: "Meetings to sit", value: meeting.meetingsToSit, hint: `Dated ${dates}`, icon: CalendarCheck, metric: "meetings_to_sit",
      previous: before?.meetingsToSit, change: before && countChange(meeting.meetingsToSit, before.meetingsToSit, against) },
    { part: "sat", label: "Sat", value: meeting.sat, hint: "Took place", icon: CheckCheck, metric: "meetings_sat",
      previous: before?.sat, change: before && countChange(meeting.sat, before.sat, against) },
    { part: "noShows", label: "No-shows", value: meeting.missed, hint: meeting.cancelled ? `Did not happen: ${meeting.noShow} no-show, ${meeting.cancelled} cancelled` : "Did not happen", icon: UserRoundX, metric: "meetings_no_show",
      previous: before?.missed, change: before && countChange(meeting.missed, before.missed, against, false) },
    { part: "showRate", label: "Show rate", value: showRate(meeting.showRate) ?? (waiting ? "Pending" : "No data"), hint: meeting.showRate.of ? `${meeting.showRate.sat} of ${meeting.showRate.of} with an outcome sat` : waiting ? "No outcome yet" : "No meetings", icon: Percent, metric: "meeting_outcomes",
      previous: before && (showRate(before.showRate) ?? "no outcomes"), change: before && rateChange(meeting.showRate.rate, before.showRate.rate, against) },
  ].filter((item) => parts.includes(item.part)).sort((a, b) => parts.indexOf(a.part) - parts.indexOf(b.part));
  const Against = against[0]!.toUpperCase() + against.slice(1);
  const part = (count: number, words: string, metric: string) => <span><Num href={drillHref(metric)}><span data-metric={`Meetings ${words}`}>{count}</span></Num> {words}</span>;
  return <section aria-labelledby="meetings-title" data-viz="meetings">
    <div className="mb-4 flex flex-wrap items-baseline gap-x-3">
      <h3 id="meetings-title" className="text-lg font-semibold">{title}</h3>
      <span className="text-xs text-muted-foreground">By the date each meeting sits: {dates}</span>
    </div>
    <Card className="overflow-hidden border-t-2 border-t-[var(--viz-focus)]">
      {attendance.length > 0 && <div className={`grid grid-cols-2 ${["", "lg:grid-cols-1", "lg:grid-cols-2", "lg:grid-cols-3", "lg:grid-cols-4"][attendance.length]}`}>{attendance.map((item) => <div key={item.label} className="flex min-w-0 flex-col transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))] lg:border-r lg:last:border-r-0">
        {/* The hover is the whole tile, as tall as the row: a neighbour that wraps makes it taller than its own link (Corwin). */}
        <Link href={drillHref(item.metric)} title={`${item.label}: ${item.hint}`} className={`block flex-1 p-4 ${before ? "pb-2" : ""}`}>
          <div className="flex items-center gap-2 text-sm text-muted-foreground xl:whitespace-nowrap"><item.icon size={16} className="shrink-0 text-[var(--viz-focus)]" aria-hidden /><span className="xl:truncate">{item.label}</span></div>
          {/* "8 · 3 more than last month": the figure, then the change in words. */}
          <div className="mt-3 flex flex-wrap items-baseline gap-x-2">
            <span className="text-2xl font-semibold tracking-tight tabular-nums" data-metric={item.label}>{item.value}</span>
            {item.change && <span className={`text-xs font-medium ${item.change.good === null ? "text-muted-foreground" : item.change.good ? "text-success-700" : "text-danger-700"}`}>{item.change.words}</span>}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground xl:truncate">{item.hint}</p>
        </Link>
        {before && <Link href={drillHref(item.metric, true)} title={`${item.label}, ${against}: open its meetings`} className="block px-4 pb-4 text-xs text-muted-foreground hover:text-accent-700 xl:truncate">
          {Against}: <span className="font-medium tabular-nums text-foreground" data-metric={`${item.label} before`}>{item.previous}</span>
        </Link>}
      </div>)}</div>}
      {/* The card adds up: every meeting to sit is sat, did not happen, not marked yet or still to come. */}
      <p className="flex flex-wrap gap-x-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
        <span>Of the {meeting.meetingsToSit} to sit:</span>{part(meeting.sat, "sat", "meetings_sat")}<span>·</span>{part(meeting.missed, "did not happen", "meetings_no_show")}<span>·</span>{part(meeting.notRecorded, "not marked yet", "meetings_not_marked")}<span>·</span>{part(meeting.upcoming, "still to come", "meetings_to_come")}
      </p>
    </Card>
    {meeting.notRecorded > 0 && parts.includes("notMarked") && <div className="mt-3 rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3">
      <p className="text-sm font-medium">{meeting.notRecorded} {meeting.notRecorded === 1 ? "meeting is" : "meetings are"} not marked yet</p>
      <p className="mt-1 text-xs text-muted-foreground">Its time has passed and nobody has said what happened, so it counts as neither sat nor a no-show, and stays out of the show rate. A calendar booking does not confirm attendance: record whether it sat, was a no-show, or was moved.</p>
      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-3">{data.unrecordedMeetings.slice(0, 3).map((row) => <UnrecordedMeeting key={row.id} row={row} />)}</ul>
      {data.unrecordedMeetings.length > 3 && <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-accent-700">Review {data.unrecordedMeetings.length - 3} more</summary>
        <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-3">{data.unrecordedMeetings.slice(3).map((row) => <UnrecordedMeeting key={row.id} row={row} />)}</ul>
      </details>}
    </div>}
    <p className="mt-3 text-xs text-muted-foreground">{MEETINGS_NOTE}</p>
  </section>;
}
