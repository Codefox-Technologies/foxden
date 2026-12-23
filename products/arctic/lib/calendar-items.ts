import type { Meeting } from "./types";

export interface OwnEvent {
  id: string;
  title: string;
  /** UTC ISO, or a date alone when all-day (its end is then the day after the last). */
  start: string;
  end: string;
  isAllDay: boolean;
  private: boolean;
  /** The viewer made it. */
  mine: boolean;
  location?: string;
  meetingUrl?: string;
  href?: string;
  guests: { email: string; name: string }[];
}

export interface EventItem {
  kind: "event";
  id: string;
  title: string;
  startedAt: string;
  durationSec: number;
  allDay: boolean;
  status: "event";
  event: OwnEvent;
}

const DAY = 86_400_000;
/** An event of many days is on each of them, up to this many. */
const MAX_DAYS = 31;

const eventIdOf = (m: Pick<Meeting, "calendarEventId">) => m.calendarEventId?.split(":", 1)[0];
const slotOf = (url: string, startMs: number) => `${url} ${Math.round(startMs / 120_000)}`;

/**
 * Also returns the cancelled meetings an event replaces: the viewer's meeting is cancelled when a colleague's
 * copy covers the call, while their own calendar still has it.
 */
export function besideMeetings(events: OwnEvent[], meetings: Meeting[], viewerId: string | undefined): { items: EventItem[]; replaced: Set<string> } {
  const mine = (m: Meeting) => m.createdBy === viewerId || (!viewerId && !!m.calendarEventId);
  const shownIds = new Set<string>();
  const slots = new Set<string>();
  const cancelled = new Map<string, string>();
  for (const m of meetings) {
    const id = mine(m) ? eventIdOf(m) : undefined;
    if (m.status === "cancelled") {
      if (id) cancelled.set(id, m.id);
      continue;
    }
    // A finished meeting records its own time: the event may have moved since.
    if (id) shownIds.add(`${id} ${Date.parse(m.startedAt)}`);
    if (m.meetingUrl) slots.add(slotOf(m.meetingUrl, Date.parse(m.startedAt)));
  }
  const items: EventItem[] = [];
  const replaced = new Set<string>();
  for (const event of events) {
    if (event.isAllDay) {
      items.push(...allDayItems(event));
      continue;
    }
    const startMs = Date.parse(event.start);
    if (shownIds.has(`${event.id} ${startMs}`) || (event.meetingUrl && slots.has(slotOf(event.meetingUrl, startMs)))) continue;
    const old = cancelled.get(event.id);
    if (old) replaced.add(old);
    const durationSec = Math.max(0, Math.round((Date.parse(event.end) - startMs) / 1000));
    items.push({ kind: "event", id: `event:${event.id}`, title: event.title, startedAt: event.start, durationSec, allDay: false, status: "event", event });
  }
  return { items, replaced };
}

/** One row a day, at the viewer's own midnight. */
function allDayItems(event: OwnEvent): EventItem[] {
  const [y, m, d] = event.start.split("-").map(Number) as [number, number, number];
  const days = Math.max(1, Math.min(MAX_DAYS, Math.round((Date.parse(event.end) - Date.parse(event.start)) / DAY)));
  return Array.from({ length: days }, (_, i) => ({
    kind: "event" as const,
    id: `event:${event.id}:${i}`,
    title: event.title,
    startedAt: new Date(y, m - 1, d + i).toISOString(),
    durationSec: 0,
    allDay: true,
    status: "event" as const,
    event,
  }));
}
