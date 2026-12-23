import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/**
 * A topic's audience rule does not change while a live journey, or one waiting for a person, goes out on it: that
 * would decide consent again for people already in it. A topic is not archived while any journey that is not archived
 * names it.
 */
export async function journeyHolding(dbx: DbOrTx, of: { topicId: string }, what: "rule" | "archive"): Promise<{ name: string } | null> {
  const holds =
    what === "rule"
      ? sql`((j.state = 'live' AND j.topic_id = ${of.topicId})
          OR EXISTS (SELECT 1 FROM journey_versions v WHERE v.journey_id = j.id AND v.state = 'waiting' AND v.topic_id = ${of.topicId}))`
      : sql`(j.topic_id = ${of.topicId}
          OR EXISTS (SELECT 1 FROM journey_versions v WHERE v.journey_id = j.id AND v.state IN ('draft', 'waiting', 'live') AND v.topic_id = ${of.topicId}))`;
  const [row] = (await dbx.execute(sql`
    SELECT j.name FROM journeys j WHERE j.state <> 'archived' AND ${holds}
    ORDER BY j.updated_at DESC LIMIT 1`)) as unknown as Array<{ name: string }>;
  return row ?? null;
}
