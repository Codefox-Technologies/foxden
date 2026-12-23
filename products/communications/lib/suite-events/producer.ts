import { createSuiteEventProducer, type SuiteEventOutboxStore } from "@codefox/shared/contracts/suite-events-client.ts";
import { and, asc, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { suiteEventsConfig } from "./emit";

/** Posted rows are kept this long (a day to look at what went out), then pruned. */
const POSTED_RETENTION_MS = 24 * 60 * 60 * 1000;

/** The outbox as the three queries the shared producer takes (Cape's, over Culpeo's table). */
function suiteEventStore(db: Database): SuiteEventOutboxStore {
  return {
    async readPending(limit) {
      return db.select({ id: suiteEventOutbox.id, event: suiteEventOutbox.event }).from(suiteEventOutbox).where(isNull(suiteEventOutbox.postedAt))
        .orderBy(asc(suiteEventOutbox.createdAt), asc(suiteEventOutbox.id)).limit(limit);
    },
    async markPosted(ids) {
      if (ids.length) await db.update(suiteEventOutbox).set({ postedAt: new Date() }).where(inArray(suiteEventOutbox.id, ids));
    },
    async recordFailure(ids, error) {
      if (ids.length) await db.update(suiteEventOutbox).set({ attempts: sql`${suiteEventOutbox.attempts} + 1`, lastError: error.slice(0, 500) })
        .where(inArray(suiteEventOutbox.id, ids));
    },
  };
}

export async function flushSuiteEvents(db: Database, opts: { fetchImpl?: typeof fetch } = {}): Promise<{ posted: number } | null> {
  const cfg = suiteEventsConfig();
  if (!cfg) return null;
  try {
    const producer = createSuiteEventProducer({ adminOrigin: cfg.origin, secret: cfg.secret, app: "communications", store: suiteEventStore(db), fetchImpl: opts.fetchImpl });
    let posted = 0;
    for (;;) {
      const r = await producer.flush();
      if (!r.ok) {
        console.warn(`suite_events_flush_failed: ${r.error}`);
        break;
      }
      posted += r.posted;
      if (r.idle) break;
    }
    await db.delete(suiteEventOutbox).where(and(isNotNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.postedAt, new Date(Date.now() - POSTED_RETENTION_MS))));
    return { posted };
  } catch {
    console.error("suite_events_flush_error");
    return null;
  }
}
