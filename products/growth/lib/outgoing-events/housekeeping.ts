import { lt } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { destinationEventDays } from "@/lib/db/schema";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { pruneSuiteEvents } from "@/lib/suite-events/producer";

export const EVENT_DAYS_KEPT = 35;

/** Settled event posts go with the destinations' own prune. */
export async function pruneEventDays(db: Db, now: Date = new Date()): Promise<number> {
  const before = new Date(now.getTime() - EVENT_DAYS_KEPT * 86_400_000).toISOString().slice(0, 10);
  const gone = await db.delete(destinationEventDays).where(lt(destinationEventDays.day, before)).returning({ day: destinationEventDays.day });
  return gone.length;
}

/** Outgoing events' daily sweeps. The suite outbox's old rows go by age whether Admin is connected or not. */
export const outgoingEventsHousekeeping: readonly Housekeeping[] = [
  { name: "outgoing event days", run: pruneEventDays },
  { name: "suite event outbox", run: pruneSuiteEvents },
];
