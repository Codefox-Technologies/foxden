import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

export async function journeyTally(dbx: DbOrTx): Promise<{ live: number; paused: number; drafts: number; inNow: number }> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*) FILTER (WHERE state = 'live')::int AS live, count(*) FILTER (WHERE state = 'paused')::int AS paused, count(*) FILTER (WHERE state = 'draft')::int AS drafts,
           (SELECT count(*) FROM journey_enrolments e JOIN journeys j ON j.id = e.journey_id WHERE e.state = 'active' AND j.state IN ('live', 'paused'))::int AS in_now
      FROM journeys`)) as unknown as Array<{ live: number; paused: number; drafts: number; in_now: number }>;
  return { live: row?.live ?? 0, paused: row?.paused ?? 0, drafts: row?.drafts ?? 0, inNow: row?.in_now ?? 0 };
}
