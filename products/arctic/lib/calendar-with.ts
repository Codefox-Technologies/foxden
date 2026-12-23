import "server-only";
import { CALENDAR_WITH_MAX_EVENTS, type CalendarWith, type CalendarWithEvent, type CalendarWithRequest } from "@codefox/shared/contracts/arctic-fennec.ts";
import { mapLimit } from "@codefox/shared/integrations/api";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { googleGetEvent } from "@codefox/shared/integrations/google-api";
import { graphHasEventUid } from "@codefox/shared/integrations/graph-api";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { calendarChanged } from "@codefox/shared/suite/fennec-messages.ts";
import { graphOwner } from "./calendar-changes";
import { calendarsWanted } from "./calendar-copy";
import { keptEvents, type KeptEvent } from "./calendar-events";
import { providerClientIds, withAccessToken } from "./calendar-provider";
import { getDb, listSyncConnections, type CalendarConnection } from "./db";
import { fennecPeoplePeer } from "./fennec-people";

/**
 * What Fennec asks of people's calendars (`calendar.with`): their events with somebody it has as a contact, each once
 * however many of them have it, and which of the events it already has are gone.
 */

/** A calendar not read for this long speaks for nobody. The loop reads each one every minute. */
const FRESH_MS = 60 * 60_000;
const LOOKUPS_AT_ONCE = 5;
const LOOKUP_DEADLINE_MS = 10_000;

const OUTLOOK = "ms:";
/** One event's name in every mailbox that has it. Graph's own id is another in each; its UID is one per occurrence. */
const keyOf = (conn: CalendarConnection, ev: KeptEvent) => (conn.provider === "microsoft" ? `${OUTLOOK}${ev.iCalUID || ev.id}` : ev.id);

const ready = (conn: CalendarConnection | undefined, now: number): conn is CalendarConnection =>
  !!conn && conn.provider !== "ics" && !conn.needsReconnectAt && now - Date.parse(conn.lastSyncedAt ?? "") < FRESH_MS;

export async function calendarsWith(ask: CalendarWithRequest): Promise<CalendarWith> {
  const db = getDb();
  const now = Date.now();
  const readers = [...new Set(ask.readers)];
  const members = db
    ? await db<{ id: string; email: string }[]>`select id, lower(email) as email from users where lower(email) = any(${readers}::text[]) and deactivated_at is null`
    : [];
  const idOf = new Map(members.map((m) => [m.email, m.id]));
  const conns = new Map((await listSyncConnections()).map((c) => [c.userId, c]));
  const speaking = new Map<string, { email: string; conn: CalendarConnection }>();
  for (const email of readers) {
    const conn = conns.get(idOf.get(email) ?? "");
    if (ready(conn, now)) speaking.set(conn.userId, { email, conn });
  }

  const wanted = await calendarsWanted(readers);
  const people = new Set(ask.people);
  const from = Date.parse(ask.from);
  const to = Date.parse(ask.to);
  const there = new Set<string>();
  const found = new Map<string, { event: KeptEvent; readers: string[] }>();
  for (const event of await keptEvents([...speaking.keys()])) {
    const { email, conn } = speaking.get(event.userId)!;
    const key = keyOf(conn, event);
    there.add(key);
    if (event.private) continue;
    if (Date.parse(event.end) <= from || Date.parse(event.start) >= to) continue;
    if (![event.organizer, ...event.attendees].some((p) => p.email && people.has(p.email.toLowerCase()))) continue;
    const had = found.get(key);
    if (!had) found.set(key, { event, readers: [email] });
    else {
      had.readers.push(email);
      // Two mailboxes hear of one change at different moments: the copy its provider changed last is the true one.
      if ((event.changedAt ?? "") > (had.event.changedAt ?? "")) had.event = event;
    }
  }
  const events = [...found].map(([key, { event, readers: whose }]) => eventOf(key, event, whose)).sort((a, b) => (a.start < b.start ? -1 : 1));

  return {
    readers: readers.map((email) => {
      const one = speaking.get(idOf.get(email) ?? "");
      if (!one) return { email, state: "none" as const, provider: null, account: null, wanted: wanted.has(email) };
      return { email, state: "ready" as const, provider: one.conn.provider === "microsoft" ? ("microsoft" as const) : ("google" as const), account: one.conn.googleEmail.toLowerCase() };
    }),
    clients: providerClientIds(),
    events: events.slice(0, CALENDAR_WITH_MAX_EVENTS),
    truncated: events.length > CALENDAR_WITH_MAX_EVENTS,
    gone: await goneOf(
      ask.known.flatMap(({ key, reader }) => {
        const one = speaking.get(idOf.get(reader) ?? "");
        return one && !there.has(key) ? [{ key, conn: one.conn }] : [];
      }),
    ),
  };
}

const orNull = (s: string | undefined) => s?.trim() || null;

function eventOf(key: string, ev: KeptEvent, readers: string[]): CalendarWithEvent {
  return {
    key,
    readers,
    title: ev.title,
    start: ev.start,
    end: ev.end,
    allDay: ev.isAllDay,
    location: orNull(ev.location),
    meetingUrl: orNull(ev.meetingUrl),
    href: orNull(ev.htmlLink),
    createdAt: ev.createdAt ?? null,
    organizer: ev.organizer.email ? { email: ev.organizer.email, name: orNull(ev.organizer.displayName), response: null } : null,
    attendees: ev.attendees.map((a) => ({ email: a.email, name: orNull(a.displayName), response: a.responseStatus })),
  };
}

/**
 * Not in what was read is not yet gone: an event moved past the days that are read looks the same. So its own calendar
 * is asked, and only a clear no counts, because Fennec chases a customer over a meeting that was cancelled.
 */
async function goneOf(missing: { key: string; conn: CalendarConnection }[]): Promise<string[]> {
  if (missing.length === 0) return [];
  const signal = AbortSignal.timeout(LOOKUP_DEADLINE_MS);
  const said = await mapLimit(missing, LOOKUPS_AT_ONCE, async ({ key, conn }) => {
    // A key from the other provider: the person changed calendars, and this one never had it.
    if (key.startsWith(OUTLOOK) !== (conn.provider === "microsoft")) return false;
    try {
      return await withAccessToken(conn, async (token) =>
        conn.provider === "microsoft"
          ? !(await graphHasEventUid(token, graphOwner(conn), key.slice(OUTLOOK.length), { signal }))
          : (await googleGetEvent(token, "primary", key, { signal })).status === "cancelled",
      );
    } catch (err) {
      return err instanceof ProviderApiError && err.kind === "not_found";
    }
  });
  return [...new Set(missing.filter((_, i) => said[i]).map((m) => m.key))];
}

/** Fennec said it does not take this person's meetings from here: when it is told of them again. */
const quietUntil = new Map<string, number>();
const QUIET_MS = 15 * 60_000;

/**
 * Tell Fennec that somebody's calendar changed, so it asks now and not at its next round. Told once and not kept: a
 * Fennec that did not hear finds the change on that round.
 */
export async function tellFennecChanged(userId: string): Promise<void> {
  const peer = fennecPeoplePeer();
  const db = getDb();
  if (!peer || !db || (quietUntil.get(userId) ?? 0) > Date.now()) return;
  const [member] = await db<{ email: string }[]>`select email from users where id = ${userId}`;
  if (!member) return;
  const said = await suiteCall(calendarChanged, { email: member.email }, { from: "recall", to: "fennec", peer, timeoutMs: 5_000 });
  if (said.ok ? !said.data.taken : said.why === "no_door") quietUntil.set(userId, Date.now() + QUIET_MS);
  else quietUntil.delete(userId);
}
