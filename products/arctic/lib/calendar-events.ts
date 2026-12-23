import "server-only";
import { zoneWallToUtc } from "@codefox/shared/time/zone.ts";
import type { Busy } from "./booking-slots";
import type { CalendarEvent } from "./calendar-shared";
import type { OwnEvent } from "./calendar-items";
import { CURRENT_KEY_VERSION, decryptSecret, encryptSecret } from "./crypto";
import { getDb } from "./db";

/**
 * A person's own calendar (`calendar_events`): what the sync read, and what their schedule shows. Nobody else is ever
 * answered from here, whatever their role. Fennec is told the events with its own contacts of the people who connected
 * their calendar there, and no private one (`lib/calendar-with.ts`).
 */

const DAY = 86_400_000;

/** What is kept of an event, sealed: what a schedule, a free time and a guest list need. Its description is not. */
type Kept = Omit<CalendarEvent, "id" | "description" | "changedAt">;

const kept = ({ id: _id, description: _description, changedAt: _changedAt, ...rest }: CalendarEvent): string => JSON.stringify(rest satisfies Kept);

function open(sealed: string, keyVersion: number): string | null {
  try {
    return decryptSecret(sealed, keyVersion);
  } catch {
    // Its key is gone: as if it were not there. The next read of the calendar writes it again.
    return null;
  }
}

export interface OwnRead {
  events: CalendarEvent[];
  /** When the read began, and how far back it went, ms. */
  readAt: number;
  from: number;
  /** The past, or what is coming, had more than the read carries, so an event missing from it may still be there. */
  truncatedPast: boolean;
  truncated: boolean;
}

/**
 * Make a person's rows what the read says. Reads can overtake each other (a push notice beside the Sync button), so of
 * two copies of an event the one the provider changed last stays, and a read takes away only what is older than itself.
 * True when anything is different now.
 */
export async function saveOwnEvents(userId: string, read: OwnRead): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const readAt = new Date(read.readAt);
  const had = new Map(
    (await db<{ event_id: string; sealed: string; key_version: number; changed_at: string | null }[]>`
      select event_id, sealed, key_version, changed_at from calendar_events where user_id = ${userId}`).map((r) => [r.event_id, r]),
  );
  const rows = [];
  for (const ev of read.events) {
    const before = had.get(ev.id);
    const text = kept(ev);
    if (before && open(before.sealed, before.key_version) === text) continue;
    rows.push({
      user_id: userId,
      event_id: ev.id,
      starts_at: ev.start,
      ends_at: ev.end,
      sealed: encryptSecret(text),
      key_version: CURRENT_KEY_VERSION,
      changed_at: ev.changedAt ?? null,
      read_at: readAt,
    });
  }
  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const done = await db`
      insert into calendar_events ${db(rows.slice(i, i + 500))}
      on conflict (user_id, event_id) do update
        set starts_at = excluded.starts_at, ends_at = excluded.ends_at, sealed = excluded.sealed, key_version = excluded.key_version,
            changed_at = excluded.changed_at, read_at = excluded.read_at
        where case when excluded.changed_at is null or calendar_events.changed_at is null or excluded.changed_at = calendar_events.changed_at
                   then excluded.read_at >= calendar_events.read_at
                   else excluded.changed_at > calendar_events.changed_at end`;
    written += done.count;
  }
  const iso = (ms: number) => new Date(ms).toISOString();
  const now = iso(read.readAt);
  // An all-day date sorts before every time of its day, so it is compared by its day.
  const gone = await db`
    delete from calendar_events
     where user_id = ${userId} and read_at <= ${readAt} and not (event_id = any(${read.events.map((e) => e.id)}::text[]))
       and (ends_at < ${iso(read.from)}
            or (starts_at < ${now} and not ${read.truncatedPast})
            or (starts_at >= ${now} and not ${read.truncated}))`;
  return written + gone.count > 0;
}

/**
 * This person's events for their schedule. Not one they declined, nor one whose meeting they deleted here: that was
 * said once already.
 */
export async function ownSchedule(userId: string): Promise<OwnEvent[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<{ event_id: string; sealed: string; key_version: number }[]>`
    select event_id, sealed, key_version from calendar_events e
     where user_id = ${userId}
       and not exists (select 1 from deleted_calendar_events d where d.owner_user_id = e.user_id and d.event_id = e.event_id)
     order by starts_at`;
  return rows.flatMap((r) => {
    const text = open(r.sealed, r.key_version);
    if (!text) return [];
    const ev = JSON.parse(text) as Kept;
    if (ev.attendees.some((a) => a.self && a.responseStatus === "declined")) return [];
    return [
      {
        id: r.event_id,
        title: ev.title,
        start: ev.start,
        end: ev.end,
        isAllDay: ev.isAllDay,
        private: ev.private,
        mine: ev.organizer.self || !ev.organizer.email,
        ...(ev.location ? { location: ev.location } : {}),
        ...(ev.meetingUrl ? { meetingUrl: ev.meetingUrl } : {}),
        ...(ev.htmlLink ? { href: ev.htmlLink } : {}),
        guests: ev.attendees.filter((a) => a.responseStatus !== "declined").map((a) => ({ email: a.email, name: a.displayName || a.email })),
      },
    ];
  });
}

/**
 * When this person is taken in a window: every event that is not marked free and that they did not decline. An all-day
 * one counts where its maker marked it busy (a day off), from midnight to midnight in `zone`.
 */
export async function ownBusy(userId: string, from: number, to: number, zone: string): Promise<Busy[]> {
  const db = getDb();
  if (!db) return [];
  // A day either way: an all-day event is stored as a date, which is no instant until a zone is named.
  const rows = await db<{ sealed: string; key_version: number }[]>`
    select sealed, key_version from calendar_events
     where user_id = ${userId} and ends_at > ${new Date(from - DAY).toISOString()} and starts_at < ${new Date(to + DAY).toISOString()}`;
  return rows.flatMap((r) => {
    const text = open(r.sealed, r.key_version);
    if (!text) return [];
    const ev = JSON.parse(text) as Kept;
    if (!ev.busy || ev.attendees.some((a) => a.self && a.responseStatus === "declined")) return [];
    const at = (when: string) => (ev.isAllDay ? zoneWallToUtc(zone, Date.parse(when)) : Date.parse(when));
    return [{ start: at(ev.start), end: at(ev.end) }];
  });
}

export interface KeptEvent extends Kept {
  userId: string;
  id: string;
  changedAt: string | null;
}

/** Everything kept of these people's calendars, for `lib/calendar-with.ts` alone. */
export async function keptEvents(userIds: string[]): Promise<KeptEvent[]> {
  const db = getDb();
  if (!db || userIds.length === 0) return [];
  const rows = await db<{ user_id: string; event_id: string; sealed: string; key_version: number; changed_at: string | null }[]>`
    select user_id, event_id, sealed, key_version, changed_at from calendar_events
     where user_id = any(${userIds}::text[]) order by starts_at, user_id`;
  return rows.flatMap((r) => {
    const text = open(r.sealed, r.key_version);
    return text ? [{ ...(JSON.parse(text) as Kept), userId: r.user_id, id: r.event_id, changedAt: r.changed_at }] : [];
  });
}
