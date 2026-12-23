import { sql } from "drizzle-orm";
import { rows, withCommandTx } from "@/lib/db/tx";
import { defineRecurring } from "@/lib/jobs/recurring";

/**
 * The access log holds an IP and user agent per request. The table refuses deletes except here, once this
 * transaction sets `sechura.public_link_purge` (0034).
 */
export const PUBLIC_ACCESS_RETENTION_DAYS = 90;
export const PUBLIC_ACCESS_PURGE_EVERY_MS = 60 * 60_000;
const BATCH = 5_000;

export async function purgePublicLinkAccess(): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await withCommandTx(async (tx) => {
      await tx.execute(sql`SET LOCAL sechura.public_link_purge = 'on'`);
      const gone = await rows(tx, sql`
        DELETE FROM public_link_access WHERE id IN (
          SELECT id FROM public_link_access WHERE at < now() - make_interval(days => ${PUBLIC_ACCESS_RETENTION_DAYS}::int) LIMIT ${BATCH})
        RETURNING id`);
      return gone.length;
    });
    total += n;
    if (n < BATCH) return total;
  }
}

defineRecurring({ kind: "public.purge", everyMs: PUBLIC_ACCESS_PURGE_EVERY_MS, run: async () => { await purgePublicLinkAccess(); } });
