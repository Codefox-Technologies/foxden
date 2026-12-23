import { createSuiteEventProducer, type SuiteEventOutboxStore } from "@codefox/shared/contracts/suite-events-client.ts";
import { and, asc, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema/suite-events";
import { logSafe } from "@/lib/log-safe";
import { suiteEventsConfig } from "./emit";

const POSTED_RETENTION_MS = 24 * 60 * 60 * 1000;

function suiteEventStore(q: DbOrTx = db): SuiteEventOutboxStore {
  return {
    async readPending(limit) {
      return q.select({ id: suiteEventOutbox.id, event: suiteEventOutbox.event }).from(suiteEventOutbox).where(isNull(suiteEventOutbox.postedAt))
        .orderBy(asc(suiteEventOutbox.createdAt), asc(suiteEventOutbox.id)).limit(limit);
    },
    async markPosted(ids) {
      if (ids.length) await q.update(suiteEventOutbox).set({ postedAt: new Date() }).where(inArray(suiteEventOutbox.id, ids));
    },
    async recordFailure(ids, error) {
      if (ids.length) await q.update(suiteEventOutbox).set({ attempts: sql`${suiteEventOutbox.attempts} + 1`, lastError: error.slice(0, 500) })
        .where(inArray(suiteEventOutbox.id, ids));
    },
  };
}

/** Beside the tick, never on a request path. Never throws: a failed batch is tried again on the next pass. */
export async function flushSuiteEvents(opts: { q?: DbOrTx; fetchImpl?: typeof fetch } = {}): Promise<{ posted: number } | null> {
  const cfg = suiteEventsConfig();
  if (!cfg) return null;
  const q = opts.q ?? db;
  try {
    const producer = createSuiteEventProducer({ adminOrigin: cfg.origin, secret: cfg.secret, app: "cape", store: suiteEventStore(q), fetchImpl: opts.fetchImpl });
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
    await q.delete(suiteEventOutbox).where(and(isNotNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.postedAt, new Date(Date.now() - POSTED_RETENTION_MS))));
    return { posted };
  } catch (error) {
    console.error(`[suite-events] flush error: ${logSafe(error)}`);
    return null;
  }
}
