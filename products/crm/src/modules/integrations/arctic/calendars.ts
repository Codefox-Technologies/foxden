import { CALENDAR_WITH_MAX_KNOWN, CALENDAR_WITH_MAX_PEOPLE, CALENDAR_WITH_MAX_READERS, sealCalendarKey, type CalendarWith, type CalendarWithEvent, type CalendarWithRequest } from "@codefox/shared/contracts/arctic-fennec.ts";
import { calendarCopy, calendarWith } from "@codefox/shared/suite/app-messages.ts";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { eq } from "drizzle-orm";
import { businessWallClock } from "@/common/business-days";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { googleConnections, microsoftConnections } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { activeUserByEmail } from "@/modules/leads/meeting-moves";
import type { CalendarEvent } from "@/modules/integrations/google/types";
import { arcticPeer } from "./booking";

/**
 * People's calendars as Arctic reads them (`calendar.with`), in the shape Fennec's own readers answer in, so what a
 * meeting does to a timeline or a lead stays one piece of code (`google/auto-sync.ts`). Asked only for people who
 * connected their calendar here, so nobody's calendar reaches the CRM who did not choose that, and Arctic's answer is
 * taken only for the very mailbox they connected. For anybody else Fennec goes on reading the calendar itself.
 */

/** `ARCTIC_CALENDARS`, and `off` whenever this Fennec has no Arctic. */
export function arcticCalendarMode(): "off" | "compare" | "on" {
  return arcticPeer() ? env().ARCTIC_CALENDARS : "off";
}

export interface CalendarOwner {
  userId: string;
  userEmail: string;
  accountEmail: string | null;
}

const DAY = 86_400_000;
const chunks = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

async function ask(data: CalendarWithRequest): Promise<CalendarWith | null> {
  const peer = arcticPeer();
  if (!peer) return null;
  const said = await suiteCall(calendarWith, data, { from: "fennec", to: "recall", peer, timeoutMs: 20_000 });
  if (said.ok) return said.data;
  console.warn(`[arctic-calendars] Arctic did not answer: ${said.why === "refused" ? said.error : said.why}`);
  return null;
}

/**
 * Each person's events with one of `people`, for the people Arctic speaks for. All or nothing: with one piece of the
 * answer missing, an event would look gone that is not.
 */
export async function calendarsFromArctic(provider: "google" | "microsoft", owners: CalendarOwner[], people: string[], window: { daysBack: number; daysAhead: number }): Promise<Map<string, CalendarEvent[]>> {
  const out = new Map<string, CalendarEvent[]>();
  const now = Date.now();
  const span = { from: new Date(now - window.daysBack * DAY).toISOString(), to: new Date(now + window.daysAhead * DAY).toISOString() };
  for (const some of chunks(owners, CALENDAR_WITH_MAX_READERS)) {
    const readers = some.map((o) => o.userEmail.toLowerCase());
    const answers: CalendarWith[] = [];
    for (const names of chunks(people, CALENDAR_WITH_MAX_PEOPLE)) {
      const said = await ask({ readers, ...span, people: names, known: [] });
      if (!said || said.truncated) return new Map();
      answers.push(said);
    }
    for (const owner of some) {
      const email = owner.userEmail.toLowerCase();
      const same = (said: CalendarWith) => said.readers.some((r) => r.email === email && r.state === "ready" && r.provider === provider && r.account === owner.accountEmail?.toLowerCase());
      if (answers.length === 0 || !answers.every(same)) continue;
      // An event with people of two pieces is in both.
      const theirs = new Map(answers.flatMap((said) => said.events.filter((ev) => ev.readers.includes(email)).map((ev) => [ev.key, toCalendarEvent(ev)])));
      out.set(owner.userId, [...theirs.values()]);
    }
  }
  return out;
}

/**
 * Copy to Arctic the connections it has none for, so their people need not connect again: only for somebody Arctic says
 * it wants one for (it has none and never had), and only where both apps use one Google or Microsoft app, since a key
 * works under no other. One that fails is left, and that person's calendar goes on being read here.
 */
export async function copyToArctic(
  provider: "google" | "microsoft",
  owners: CalendarOwner[],
  from: { clientId: string | null; keyOf: (userId: string) => Promise<{ refreshToken: string; scopes: string[] }> },
): Promise<void> {
  const peer = arcticPeer();
  if (!peer || !from.clientId) return;
  const now = new Date().toISOString();
  for (const some of chunks(owners.filter((o) => o.accountEmail), CALENDAR_WITH_MAX_READERS)) {
    const said = await ask({ readers: some.map((o) => o.userEmail.toLowerCase()), from: now, to: now, people: [], known: [] });
    if (said?.clients?.[provider] !== from.clientId) return;
    const wanted = new Set(said.readers.filter((r) => r.wanted).map((r) => r.email));
    for (const owner of some) {
      const email = owner.userEmail.toLowerCase();
      if (!wanted.has(email)) continue;
      try {
        const { refreshToken, scopes } = await from.keyOf(owner.userId);
        const copy = { email, provider, account: owner.accountEmail!.toLowerCase(), scopes, sealed: sealCalendarKey(peer.secret, email, refreshToken) };
        const answer = await suiteCall(calendarCopy, copy, { from: "fennec", to: "recall", peer, timeoutMs: 20_000 });
        console.log(`[arctic-calendars] ${owner.userId}: ${answer.ok && answer.data.copied ? "calendar connection copied to Arctic" : "calendar connection not copied"}`);
      } catch {
        // Its own provider refuses the key: this person has to connect again whatever happens here.
      }
    }
  }
}

/** Which of these synced events are gone from the calendar they came from, by whose it is. */
export async function goneInArctic(owners: CalendarOwner[], missing: { externalId: string; userId: string }[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const emailOf = new Map(owners.map((o) => [o.userId, o.userEmail.toLowerCase()]));
  const day = new Date().toISOString();
  for (const some of chunks(missing, CALENDAR_WITH_MAX_KNOWN)) {
    const known = some.map((m) => ({ key: m.externalId, reader: emailOf.get(m.userId)! }));
    const said = await ask({ readers: [...new Set(known.map((k) => k.reader))], from: day, to: day, people: [], known });
    for (const m of some) if (said?.gone.includes(m.externalId)) out.set(m.userId, [...(out.get(m.userId) ?? []), m.externalId]);
  }
  return out;
}

function toCalendarEvent(ev: CalendarWithEvent): CalendarEvent {
  // An all-day event is a business day, as Fennec's own readers have it.
  const when = (at: string) => (ev.allDay ? businessWallClock(at.slice(0, 10), "00:00").toISOString() : at);
  return {
    id: ev.key,
    status: null,
    created: ev.createdAt,
    subject: ev.title,
    organizer: { email: ev.organizer?.email ?? null, name: ev.organizer?.name ?? null },
    attendees: ev.attendees.map((a) => ({ email: a.email, name: a.name, responseStatus: a.response })),
    start: when(ev.start),
    end: when(ev.end),
    location: ev.location,
    meetingUrl: ev.meetingUrl,
    webLink: ev.href,
  };
}

/** How far two readings of one calendar agree, in numbers alone. Private events are only ever in Fennec's own. */
export function compareCalendars(own: CalendarEvent[], arctic: CalendarEvent[]): { same: number; moved: number; onlyFennec: number; onlyArctic: number } {
  const theirs = new Map(arctic.map((ev) => [ev.id, ev]));
  const out = { same: 0, moved: 0, onlyFennec: 0, onlyArctic: 0 };
  for (const ev of own) {
    const other = theirs.get(ev.id);
    theirs.delete(ev.id);
    if (!other) out.onlyFennec++;
    else if (Date.parse(other.start) === Date.parse(ev.start)) out.same++;
    else out.moved++;
  }
  out.onlyArctic = theirs.size;
  return out;
}

/** Arctic says somebody's calendar changed. Taken when their meetings come from there: the worker then asks for them. */
export async function calendarChangedInArctic(db: DbOrTx, email: string): Promise<{ taken: boolean }> {
  if (arcticCalendarMode() !== "on") return { taken: false };
  const user = await activeUserByEmail(db, email);
  if (!user) return { taken: false };
  const [[google], [microsoft]] = await Promise.all([
    db.select({ id: googleConnections.userId }).from(googleConnections).where(eq(googleConnections.userId, user.id)),
    db.select({ id: microsoftConnections.userId }).from(microsoftConnections).where(eq(microsoftConnections.userId, user.id)),
  ]);
  if (!google && !microsoft) return { taken: false };
  await enqueueJob(db, "calendar.from_arctic", { userId: user.id });
  return { taken: true };
}
