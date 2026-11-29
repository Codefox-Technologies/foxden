import { badgeForViewer } from "./auto-join";
import type { CalendarViewItem } from "./calendar-merge";
import type { CalendarEvent } from "./calendar-shared";
import type { AutoJoinRule } from "./types";

/**
 * The calendar's head figures (canon 4.5, a collection's strip) and the
 * sentence beside them, counted off the items the calendar actually draws for
 * the period on screen, so the head and the grid cannot disagree (canon 10).
 *
 * A cancelled meeting is drawn struck through and is not a meeting anybody
 * will hold, so it is left out of every count. The same goes for an event the
 * viewer declined (drawn struck through too) and an all-day event (an "Out of
 * office" is not a meeting, and the week grid does not draw one at all). An invitation that is not a
 * meeting row yet (a calendar event Arctic has not imported) has no notetaker
 * plan of its own, so it counts as a meeting and as upcoming, never as joined.
 */
export interface CalendarFigures {
  /** Meetings in the period, cancelled ones left out. */
  total: number;
  /** Those still to start. */
  upcoming: number;
  /** Upcoming meetings the notetaker will join: due by the viewer's rule, or already sent. */
  joining: number;
  /** Meetings in the period with a finished recording. */
  recorded: number;
  /** Meetings the notetaker could not join or record. */
  missed: number;
}

/** True when the connected user has explicitly declined this event. The grid
 *  draws such a chip struck through; the figures leave it out. */
export function isSelfDeclined(e: CalendarEvent): boolean {
  return (e.attendees ?? []).some((a) => a.self && a.responseStatus === "declined");
}

/** True when a day (`Date.toDateString()` key) falls inside [from, to). */
const within = (day: string, from: Date, to: Date) => {
  const at = new Date(day);
  return at >= from && at < to;
};

export function calendarFigures(
  byDay: Map<string, CalendarViewItem[]>,
  period: { from: Date; to: Date },
  now: Date,
  viewerRule: AutoJoinRule | null,
): CalendarFigures {
  const out: CalendarFigures = { total: 0, upcoming: 0, joining: 0, recorded: 0, missed: 0 };
  for (const [day, items] of byDay) {
    if (!within(day, period.from, period.to)) continue;
    for (const item of items) {
      if (item.kind === "event") {
        // Cancelled instances are filtered out server-side (calendar-shared.ts).
        if (item.event.isAllDay || isSelfDeclined(item.event)) continue;
        out.total++;
        if (item.startedAt >= now) out.upcoming++;
        continue;
      }
      const m = item.meeting;
      if (m.status === "cancelled") continue;
      out.total++;
      if (m.status === "done") out.recorded++;
      if (m.status === "failed" || m.status === "not_recorded") out.missed++;
      if (item.startedAt < now) continue;
      out.upcoming++;
      if (m.status === "scheduled" || badgeForViewer(m, viewerRule) === "will_join") out.joining++;
    }
  }
  return out;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The head's one sentence, in the figures the band shows: how many meetings
 * the period holds, and of the ones still to come, how many the notetaker
 * joins. `span` is "this month" or "this week".
 */
export function calendarSentence(f: CalendarFigures, span: string): string {
  const held = `${plural(f.total, "meeting", "meetings")} ${span}`;
  if (f.upcoming === 0) return `${held}, none still to come.`;
  return `${held} · ${f.upcoming} upcoming, the notetaker joins ${f.joining} of them.`;
}
