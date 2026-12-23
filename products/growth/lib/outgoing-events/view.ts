import { and, count, eq, gt, inArray, max, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents, destinationEventDays, destinationEvents, destinationPosts, destinations, users } from "@/lib/db/schema";
import { eventsToday } from "@/lib/destinations/posts";
import { EVENT_TYPES, wordsOf, type EventType } from "./catalogue";

export interface DestinationEventsView {
  events: Array<{ type: EventType; label: string; chosenAt: Date }>;
  carriesEmail: boolean;
  carriesEmailByName: string | null;
  carriesEmailAt: Date | null;
  cap: number;
  today: number;
  skippedToday: number;
  waiting: number;
  oldestWaiting: Date | null;
  droppedSinceOn: number;
}

export async function destinationEventsView(dbx: DbOrTx, destinationId: string, now: Date = new Date()): Promise<DestinationEventsView | null> {
  const [dest] = await dbx
    .select({ carriesEmail: destinations.carriesEmail, carriesEmailAt: destinations.carriesEmailAt, byName: users.name, cap: destinations.eventDailyCap })
    .from(destinations)
    .leftJoin(users, eq(users.id, destinations.carriesEmailBy))
    .where(eq(destinations.id, destinationId))
    .limit(1);
  if (!dest) return null;
  const chosen = await dbx.select({ type: destinationEvents.eventType, at: destinationEvents.chosenAt }).from(destinationEvents).where(eq(destinationEvents.destinationId, destinationId));
  const at = new Map(chosen.map((c) => [c.type, c.at]));
  const events = EVENT_TYPES.filter((t) => at.has(t)).map((t) => ({ type: t, label: wordsOf(t).label, chosenAt: at.get(t)! }));
  const day = now.toISOString().slice(0, 10);
  const [skipped] = await dbx.select({ n: destinationEventDays.skipped }).from(destinationEventDays).where(and(eq(destinationEventDays.destinationId, destinationId), eq(destinationEventDays.day, day))).limit(1);
  const ofEvents = and(eq(destinationPosts.destinationId, destinationId), eq(destinationPosts.source, "event"));
  const [waiting] = await dbx
    .select({ n: count(), oldest: sql<Date | null>`min(${destinationPosts.createdAt})` })
    .from(destinationPosts)
    .where(and(ofEvents, inArray(destinationPosts.state, ["queued", "sending"])));
  const [lastOn] = await dbx.select({ at: max(auditEvents.at) }).from(auditEvents).where(and(eq(auditEvents.action, "destination.turned_on"), eq(auditEvents.targetId, destinationId)));
  const [dropped] = await dbx
    .select({ n: count() })
    .from(destinationPosts)
    .where(and(ofEvents, eq(destinationPosts.state, "dropped"), ...(lastOn?.at ? [gt(destinationPosts.finishedAt, lastOn.at)] : [])));
  return {
    events,
    carriesEmail: dest.carriesEmail,
    carriesEmailByName: dest.byName ?? null,
    carriesEmailAt: dest.carriesEmailAt,
    cap: dest.cap,
    today: await eventsToday(dbx, destinationId, now, dest.cap),
    skippedToday: skipped?.n ?? 0,
    waiting: waiting?.n ?? 0,
    oldestWaiting: waiting?.oldest ? new Date(waiting.oldest) : null,
    droppedSinceOn: dropped?.n ?? 0,
  };
}

export async function eventCounts(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await dbx
    .select({ id: destinationEvents.destinationId, n: count() })
    .from(destinationEvents)
    .where(and(inArray(destinationEvents.destinationId, [...ids]), inArray(destinationEvents.eventType, EVENT_TYPES)))
    .groupBy(destinationEvents.destinationId);
  return new Map(rows.map((r) => [r.id, r.n]));
}
