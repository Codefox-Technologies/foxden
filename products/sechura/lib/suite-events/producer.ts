import { and, asc, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { createSuiteEventProducer, type SuiteEventOutboxStore } from "@codefox/shared/contracts/suite-events-client.ts";
import { getDb } from "@/lib/db/client";
import { suiteEventOutbox as outbox } from "@/lib/db/schema/suite-events";
import { DAY_MS } from "@/lib/jobs/recurring";
import { adminPeer } from "./subscribe";

/** Signed with Sechura's feed secret. An Admin that is down leaves the rows waiting for the next run. */
export const FLUSH_EVERY_MS = 60_000;
/** Longer than a late item is looked back for (./late.ts), so its row is still there to stop it being told again. */
const POSTED_DAYS = 7;
const WAITING_DAYS = 30;

const store: SuiteEventOutboxStore = {
  readPending: (limit) => getDb().select({ id: outbox.id, event: outbox.event }).from(outbox).where(isNull(outbox.postedAt)).orderBy(asc(outbox.createdAt), asc(outbox.id)).limit(limit),
  async markPosted(ids) {
    if (ids.length) await getDb().update(outbox).set({ postedAt: new Date() }).where(inArray(outbox.id, ids));
  },
  async recordFailure(ids, error) {
    if (ids.length) await getDb().update(outbox).set({ attempts: sql`${outbox.attempts} + 1`, lastError: error.slice(0, 500) }).where(inArray(outbox.id, ids));
  },
};

/** In batches, until one fails or nothing is left; then the old rows go. How many were posted. */
export async function flushSuiteEvents(deps: { fetchImpl?: typeof fetch; now?: Date } = {}): Promise<number> {
  const peer = adminPeer();
  if (!peer) return 0;
  const producer = createSuiteEventProducer({ adminOrigin: peer.origin, secret: peer.secret, app: "sechura", store, fetchImpl: deps.fetchImpl });
  let posted = 0;
  for (;;) {
    const r = await producer.flush();
    posted += r.posted;
    if (!r.ok) console.warn(`[suite-events] flush failed: ${r.error}`);
    if (!r.ok || r.idle) break;
  }
  const before = (days: number) => new Date((deps.now ?? new Date()).getTime() - days * DAY_MS);
  await getDb().delete(outbox).where(or(lt(outbox.postedAt, before(POSTED_DAYS)), and(isNull(outbox.postedAt), lt(outbox.createdAt, before(WAITING_DAYS)))));
  return posted;
}
