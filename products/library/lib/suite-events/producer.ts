/**
 * Posts Library's waiting suite events to Foxden Admin (`/api/events`, signed with Library's feed secret), from the
 * delivery lane (lib/outbox/handlers/suite-events.ts), and prunes what was posted a day ago. Inert without Admin, and
 * it never throws: Admin being down leaves the rows waiting, and they go on the next run.
 */
import { createSuiteEventProducer, type SuiteEventOutboxStore } from "@codefox/shared/contracts/suite-events-client.ts";
import { and, asc, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { suiteEventsConfig } from "./config";

/** A posted row is kept this long, then removed. */
export const POSTED_RETENTION_MS = 24 * 60 * 60 * 1000;

/** The outbox as the three queries the shared producer takes. */
export function suiteEventStore(dbx: DbOrTx): SuiteEventOutboxStore {
  return {
    async readPending(limit) {
      return dbx
        .select({ id: suiteEventOutbox.id, event: suiteEventOutbox.event })
        .from(suiteEventOutbox)
        .where(isNull(suiteEventOutbox.postedAt))
        .orderBy(asc(suiteEventOutbox.createdAt), asc(suiteEventOutbox.id))
        .limit(limit);
    },
    async markPosted(ids) {
      if (ids.length) await dbx.update(suiteEventOutbox).set({ postedAt: new Date() }).where(inArray(suiteEventOutbox.id, ids));
    },
    async recordFailure(ids, error) {
      if (ids.length) {
        await dbx
          .update(suiteEventOutbox)
          .set({ attempts: sql`${suiteEventOutbox.attempts} + 1`, lastError: error.slice(0, 500) })
          .where(inArray(suiteEventOutbox.id, ids));
      }
    },
  };
}

/** Everything waiting, in batches, until a batch fails or nothing is left; then the prune. Null when Admin is not connected. */
export async function flushSuiteEvents(dbx: DbOrTx, options: { fetchImpl?: typeof fetch; now?: Date } = {}): Promise<{ posted: number } | null> {
  const cfg = suiteEventsConfig();
  if (!cfg) return null;
  try {
    const producer = createSuiteEventProducer({ adminOrigin: cfg.origin, secret: cfg.secret, app: "library", store: suiteEventStore(dbx), fetchImpl: options.fetchImpl });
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
    const now = options.now ?? new Date();
    await dbx.delete(suiteEventOutbox).where(and(isNotNull(suiteEventOutbox.postedAt), lt(suiteEventOutbox.postedAt, new Date(now.getTime() - POSTED_RETENTION_MS))));
    return { posted };
  } catch (err) {
    console.error("[suite-events] flush error:", err instanceof Error ? err.message : err);
    return null;
  }
}
