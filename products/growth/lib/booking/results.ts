import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/** A cancelled one is left out. */
export async function meetingsBooked(dbx: DbOrTx, of: { campaignId: string } | { journeyId: string } | { pageId: string }, since?: Date): Promise<number> {
  const which =
    "campaignId" in of
      ? sql`campaign_id = ${of.campaignId}`
      : "journeyId" in of
        ? sql`source_kind = 'journey' AND source_id = ${of.journeyId}`
        : sql`source_kind = 'page' AND source_id = ${of.pageId}`;
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM link_bookings WHERE ${which} AND state <> 'cancelled'${since ? sql` AND booked_at >= ${since.toISOString()}::timestamptz` : sql``}`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}
