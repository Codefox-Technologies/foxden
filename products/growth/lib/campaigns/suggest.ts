import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/** Read only. Each reader's first open as an instant, so the browser buckets them on the person's own clock. */
export async function openTimes(dbx: DbOrTx, campaigns = 5, cap = 3000): Promise<{ emails: number; opens: number[] }> {
  const rows = (await dbx.execute(sql`
    WITH last AS (
      SELECT id FROM campaigns WHERE journey_id IS NULL AND state = 'sent' AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT ${campaigns}
    )
    SELECT (SELECT count(*)::int FROM last) AS emails,
           coalesce((SELECT array_agg(t) FROM (SELECT extract(epoch FROM r.first_opened_at)::bigint AS t FROM campaign_recipients r JOIN last ON last.id = r.campaign_id
                     WHERE r.first_opened_at IS NOT NULL ORDER BY r.first_opened_at DESC LIMIT ${cap}) x), '{}') AS opens`)) as unknown as Array<{ emails: number; opens: Array<number | string> }>;
  const row = rows[0];
  return { emails: row?.emails ?? 0, opens: (row?.opens ?? []).map(Number) };
}
