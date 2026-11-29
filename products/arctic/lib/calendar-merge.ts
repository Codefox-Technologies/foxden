import type { Meeting } from "./types";
// Straight to the neutral module: this file is client-safe and has no business
// reaching through the `server-only` Google module for a type.
import type { CalendarEvent } from "./calendar-shared";

/**
 * Pure merge helper shared between CalendarView and the tests. Buckets a
 * meeting list + calendar-event list by calendar-day (using `toDateString` as
 * the key so tz-naive rendering stays consistent with the grid). An event
 * whose `${id}:${start}` matches a `Meeting.calendarEventId` doesn't render
 * its own chip — the meeting chip wins visually — but the event is PAIRED
 * onto the meeting item so the details popover can show the event-only fields
 * (htmlLink / description / location) a Meeting row doesn't store.
 *
 * Per-day items are sorted: earliest first, then meetings before events on a
 * same-minute tie so the dispatched call reads above the surrounding invites.
 */

export type CalendarViewItem =
  | {
      kind: "meeting";
      meeting: Meeting;
      /**
       * The calendar event this meeting was materialized from, when it falls
       * inside the fetched window. Undefined for manual meetings and when the
       * source event is outside the window / no longer returned by Google.
       */
      event?: CalendarEvent;
      startedAt: Date;
      minutes: number;
    }
  | { kind: "event"; event: CalendarEvent; startedAt: Date; minutes: number };

type MeetingItem = Extract<CalendarViewItem, { kind: "meeting" }>;

/** Minutes the meeting block spans — scheduled/short meetings get a legible floor. */
export function blockMinutes(m: Meeting): number {
  return Math.max(Math.round(m.durationSec / 60), 30);
}

/** Same floor as meetings — a 5-minute event still gets a readable half-hour block. */
export function blockMinutesForEvent(e: CalendarEvent): number {
  return Math.max(30, Math.round((+new Date(e.end) - +new Date(e.start)) / 60_000));
}

/**
 * Bucket `meetings` + `events` into a `date-string → items[]` map. Events
 * already materialized as meetings don't get their own chip — they attach to
 * the matching meeting item as `item.event` instead (popover pairing).
 */
export function buildDayMap(
  meetings: Meeting[],
  events: CalendarEvent[],
): Map<string, CalendarViewItem[]> {
  const map = new Map<string, CalendarViewItem[]>();
  // First meeting item per `${eventId}:${startISO}` key — the matched event is
  // attached to it below. First-wins mirrors the DB's unique calendarEventId
  // index; a duplicate key here would be a defect upstream, not a render choice.
  const byCalKey = new Map<string, MeetingItem>();
  for (const m of meetings) {
    const startedAt = new Date(m.startedAt);
    const key = startedAt.toDateString();
    const list = map.get(key) ?? [];
    const item: MeetingItem = { kind: "meeting", meeting: m, startedAt, minutes: blockMinutes(m) };
    list.push(item);
    map.set(key, list);
    if (m.calendarEventId && !byCalKey.has(m.calendarEventId)) {
      byCalKey.set(m.calendarEventId, item);
    }
  }
  for (const e of events) {
    const matched = byCalKey.get(`${e.id}:${e.start}`);
    if (matched) {
      matched.event = e; // meeting chip wins visually; popover still gets the event
      continue;
    }
    const startedAt = new Date(e.start);
    const key = startedAt.toDateString();
    const list = map.get(key) ?? [];
    list.push({
      kind: "event",
      event: e,
      startedAt,
      minutes: blockMinutesForEvent(e),
    });
    map.set(key, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => {
      const at = +a.startedAt;
      const bt = +b.startedAt;
      if (at !== bt) return at - bt;
      if (a.kind !== b.kind) return a.kind === "meeting" ? -1 : 1;
      return 0;
    });
  }
  return map;
}
