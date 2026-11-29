import { and, inArray, isNull, isNotNull, lt, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { suiteEventOutbox } from "@/db/schema";
import { emitSuiteEventVia, type SuiteEventEmitInput } from "@codefox/shared/contracts/suite-events-emit";
import type { SuiteEvent, SuiteEventType } from "@codefox/shared/contracts/suite-events";

/**
 * The producer half of the suite event feed. `emitSuiteEvent` is called inside
 * the domain write's own transaction, so the event exists exactly when the
 * change does. The store functions are the `SuiteEventOutboxStore` port the
 * shared producer drives from `worker/suite-events-producer.ts`.
 */

type EmitArgs<T extends SuiteEventType> = Omit<SuiteEventEmitInput<T>, "eventId">;

/**
 * Append one event. A no-op without the Admin connection (`mcpAuditRail`), so a
 * box with no Admin never grows the table. A build or validation failure is
 * logged and swallowed: an event must never fail the change it describes.
 */
export async function emitSuiteEvent<T extends SuiteEventType>(tx: DbOrTx, args: EmitArgs<T>): Promise<void> {
  await emitSuiteEventVia(
    {
      enabled: () => features.mcpAuditRail(),
      newEventId: () => newId("soe"),
      // Fennec has no tenancy columns, so every event is the install's own.
      orgId: null,
      insert: async (event) => {
        await tx.insert(suiteEventOutbox).values({ id: event.id, event });
      },
    },
    args,
  );
}

/** FIFO over rows not yet posted. */
export async function readPendingSuiteEvents(db: DbOrTx, limit: number): Promise<{ id: string; event: SuiteEvent }[]> {
  const rows = await db
    .select({ id: suiteEventOutbox.id, event: suiteEventOutbox.event })
    .from(suiteEventOutbox)
    .where(isNull(suiteEventOutbox.postedAt))
    .orderBy(suiteEventOutbox.createdAt)
    .limit(limit);
  return rows.map((r) => ({ id: r.id, event: r.event as SuiteEvent }));
}

export async function markSuiteEventsPosted(db: DbOrTx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(suiteEventOutbox)
    .set({ postedAt: new Date() })
    .where(and(inArray(suiteEventOutbox.id, ids), isNull(suiteEventOutbox.postedAt)));
}

export async function recordSuiteEventFailure(db: DbOrTx, ids: string[], error: string): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(suiteEventOutbox)
    .set({ attempts: sql`${suiteEventOutbox.attempts} + 1`, lastError: error.slice(0, 500) })
    .where(inArray(suiteEventOutbox.id, ids));
}

/** Drop rows posted more than `olderThanMs` ago (a day by default). */
export async function pruneSuiteEvents(db: DbOrTx, olderThanMs = 24 * 60 * 60 * 1000): Promise<void> {
  await db
    .delete(suiteEventOutbox)
    .where(and(isNotNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.postedAt, new Date(Date.now() - olderThanMs))));
}
