import { createSuiteEventProducer, type SuiteEventOutboxStore } from "@codefox/shared/contracts/suite-events-client.ts";
import { and, asc, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { suiteEventsConfig } from "./config";

/** Posted rows are kept this long (a day to look at what went out), then pruned. */
export const POSTED_RETENTION_MS = 24 * 60 * 60 * 1000;

/** The outbox table as the three queries the shared producer takes. */
export function suiteEventStore(dbx: DbOrTx = db): SuiteEventOutboxStore {
  return {
    async readPending(limit) {
      const rows = await dbx
        .select({ id: suiteEventOutbox.id, event: suiteEventOutbox.event })
        .from(suiteEventOutbox)
        .where(isNull(suiteEventOutbox.postedAt))
        .orderBy(asc(suiteEventOutbox.createdAt), asc(suiteEventOutbox.id))
        .limit(limit);
      return rows;
    },
    async markPosted(ids) {
      if (ids.length === 0) return;
      await dbx
        .update(suiteEventOutbox)
        .set({ postedAt: new Date() })
        .where(inArray(suiteEventOutbox.id, ids));
    },
    async recordFailure(ids, error) {
      if (ids.length === 0) return;
      await dbx
        .update(suiteEventOutbox)
        .set({ attempts: sql`${suiteEventOutbox.attempts} + 1`, lastError: error.slice(0, 500) })
        .where(inArray(suiteEventOutbox.id, ids));
    },
  };
}

export async function pruneSuiteEvents(dbx: DbOrTx = db, now: Date = new Date()): Promise<void> {
  await dbx
    .delete(suiteEventOutbox)
    .where(and(isNotNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.postedAt, new Date(now.getTime() - POSTED_RETENTION_MS))));
}

/** One flush of the outbox to Admin, then the prune. Inert without Admin; never throws. */
export async function flushSuiteEvents(
  options: { dbx?: DbOrTx; fetchImpl?: typeof fetch } = {},
): Promise<{ posted: number } | null> {
  const cfg = suiteEventsConfig();
  if (!cfg) return null;
  const dbx = options.dbx ?? db;
  try {
    const producer = createSuiteEventProducer({
      adminOrigin: cfg.origin,
      secret: cfg.secret,
      app: "corsac",
      store: suiteEventStore(dbx),
      fetchImpl: options.fetchImpl,
    });
    let posted = 0;
    // Drain a backlog in one visit, but a failed batch ends it (recordFailure ran).
    for (;;) {
      const r = await producer.flush();
      if (!r.ok) {
        console.warn(`[suite-events] flush failed: ${r.error}`);
        break;
      }
      posted += r.posted;
      if (r.idle) break;
    }
    await pruneSuiteEvents(dbx);
    return { posted };
  } catch (err) {
    console.error("[suite-events] flush error:", err instanceof Error ? err.message : err);
    return null;
  }
}

let lastFlush = 0;
let inFlight: Promise<unknown> | null = null;
const FLUSH_EVERY_MS = 15_000;

/** The worker's per-cycle hook: at most one flush per interval, single-flight. */
export function flushSuiteEventsIfStale(now: number = Date.now()): Promise<unknown> {
  if (inFlight) return inFlight;
  if (now - lastFlush < FLUSH_EVERY_MS) return Promise.resolve();
  lastFlush = now;
  inFlight = flushSuiteEvents().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
