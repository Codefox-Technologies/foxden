import { createSuiteEventProducer, type SuiteEventOutboxStore } from "@codefox/shared/contracts/suite-events-client.ts";
import { and, asc, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { adminConnected, env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";

/**
 * Posts Growth's waiting suite events to Foxden Admin, signed with Growth's feed secret. Inert without Admin, and it
 * never throws: while Admin is down the rows wait for the next run.
 */

export const FLUSH_EVERY_MS = 15_000;
const POSTED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Kept this long, then removed: Admin was disconnected after it was written, or down this long. */
const WAITING_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** By age alone, connected or not. */
export async function pruneSuiteEvents(dbx: DbOrTx, now: Date = new Date()): Promise<number> {
  const gone = await dbx
    .delete(suiteEventOutbox)
    .where(
      or(
        and(isNotNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.postedAt, new Date(now.getTime() - POSTED_RETENTION_MS))),
        and(isNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.createdAt, new Date(now.getTime() - WAITING_RETENTION_MS))),
      ),
    )
    .returning({ id: suiteEventOutbox.id });
  return gone.length;
}

function suiteEventStore(dbx: DbOrTx): SuiteEventOutboxStore {
  return {
    async readPending(limit) {
      return dbx.select({ id: suiteEventOutbox.id, event: suiteEventOutbox.event }).from(suiteEventOutbox).where(isNull(suiteEventOutbox.postedAt)).orderBy(asc(suiteEventOutbox.createdAt), asc(suiteEventOutbox.id)).limit(limit);
    },
    async markPosted(ids) {
      if (ids.length) await dbx.update(suiteEventOutbox).set({ postedAt: new Date() }).where(inArray(suiteEventOutbox.id, ids));
    },
    async recordFailure(ids, error) {
      if (ids.length) await dbx.update(suiteEventOutbox).set({ attempts: sql`${suiteEventOutbox.attempts} + 1`, lastError: error.slice(0, 500) }).where(inArray(suiteEventOutbox.id, ids));
    },
  };
}

/** Null when Admin is not connected. */
export async function flushSuiteEvents(dbx: DbOrTx, options: { fetchImpl?: typeof fetch; now?: Date } = {}): Promise<{ posted: number } | null> {
  const e = env();
  if (!adminConnected(e)) return null;
  try {
    const producer = createSuiteEventProducer({ adminOrigin: e.CODEFOX_AUTH_ORIGIN!, secret: e.CODEFOX_AUTH_FEED_SECRET!, app: "growth", store: suiteEventStore(dbx), fetchImpl: options.fetchImpl });
    let posted = 0;
    for (;;) {
      const r = await producer.flush();
      if (!r.ok) {
        console.warn(`[suite-events] flush failed: ${r.error}`);
        break;
      }
      posted += r.posted;
      if (r.idle) break;
    }
    await pruneSuiteEvents(dbx, options.now ?? new Date());
    return { posted };
  } catch (err) {
    console.error("[suite-events] flush error:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function runSuiteEventsFlush(db: Db, jobId: string, now: Date = new Date()): Promise<void> {
  if (!adminConnected()) return;
  await enqueueNextRun(db, "suite_events.flush", jobId, new Date(now.getTime() + FLUSH_EVERY_MS));
  await flushSuiteEvents(db, { now });
}

export async function enqueueSuiteEventsFlushOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  if (!adminConnected()) return;
  await enqueueChainOnBoot(dbx, "suite_events.flush", `suite_events.flush:boot:${new Date().toISOString().slice(0, 16)}`);
}
