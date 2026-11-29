/**
 * How long an inbox entry is kept (design §9): `LIBRARY_INBOX_RETENTION_DAYS` after
 * it was written (or last rewritten), read or not, and the record of each digest sent the same. Deleted a
 * batch at a time, so a first sweep of a long-lived install never holds a long lock. The delivery lane runs
 * it hourly (lib/outbox/handlers/notices.ts).
 */
import { createNotificationStore } from "@codefox/shared/notifications/store.ts";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";

const BATCH = 5_000;
const store = createNotificationStore({ table: notifications });

export async function sweepNotices(db: Db, opts: { retentionDays: number }): Promise<{ entries: number; digests: number }> {
  const cutoff = sql`now() - make_interval(days => ${opts.retentionDays})`;
  const entries = await store.sweep(db, { olderThan: new Date(Date.now() - opts.retentionDays * 86_400_000), batch: BATCH });
  const digests = (await db.execute(sql`DELETE FROM digests WHERE created_at < ${cutoff} RETURNING user_id`)) as unknown as unknown[];
  return { entries, digests: digests.length };
}
