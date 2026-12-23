import { createSuiteEventProducer, type SuiteEventOutboxStore } from "@codefox/shared/contracts/suite-events-client.ts";
import { and, asc, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { suiteEventsConfig } from "./config";

/** Posted rows are kept this long (a day to look at what went out), then pruned. */
const POSTED_RETENTION_MS = 24 * 60 * 60 * 1000;

/** The outbox as the three queries the shared producer takes (Corsac's and Cape's, over Pampas' table). */
const suiteEventStore: SuiteEventOutboxStore = {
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

async function flushSuiteEvents(): Promise<void> {
  const cfg = suiteEventsConfig();
  if (!cfg) return;
  try {
    const producer = createSuiteEventProducer({ adminOrigin: cfg.origin, secret: cfg.secret, app: "pampas", store: suiteEventStore });
    for (;;) {
      const r = await producer.flush();
      if (!r.ok) {
        console.warn(`[suite-events] flush failed: ${r.error}`);
        break;
      }
      if (r.idle) break;
    }
    const cutoff = new Date(Date.now() - POSTED_RETENTION_MS);
    await db.delete(suiteEventOutbox).where(and(isNotNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.postedAt, cutoff)));
  } catch (error) {
    console.error(`[suite-events] flush error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

let lastFlush = 0;
let inFlight: Promise<unknown> | null = null;
const FLUSH_EVERY_MS = 15_000;

/** The worker's hook before each cycle: at most one flush for each interval, one at a time. */
export function flushSuiteEventsIfStale(now: number = Date.now()): Promise<unknown> {
  if (inFlight) return inFlight;
  if (now - lastFlush < FLUSH_EVERY_MS) return Promise.resolve();
  lastFlush = now;
  inFlight = flushSuiteEvents().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
