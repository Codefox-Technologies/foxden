import { sql } from "drizzle-orm";
import type { DestinationUser } from "@/lib/destinations/users";

/** Removing a destination is never refused for a survey: its posts stop. */
export const surveysDestinationUse: DestinationUser = {
  usedBy: async (dbx, ids) => {
    if (ids.length === 0) return [];
    const rows = (await dbx.execute(sql`
      SELECT d.id AS destination_id, s.name FROM surveys s, unnest(s.low_score_destination_ids) AS d(id)
      WHERE s.archived_at IS NULL AND d.id IN ${[...ids]} ORDER BY s.name, s.id`)) as unknown as Array<{ destination_id: string; name: string }>;
    return rows.map((r) => ({ destinationId: r.destination_id, label: `Survey low scores: ${r.name}`, href: "/reviews" }));
  },
  removeRefusal: async () => null,
};
