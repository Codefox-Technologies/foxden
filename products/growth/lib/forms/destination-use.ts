import { sql } from "drizzle-orm";
import type { DestinationUser } from "@/lib/destinations/users";

/** Removing a destination is never refused for a form: its posts stop. */
export const signupsDestinationUse: DestinationUser = {
  usedBy: async (dbx, ids) => {
    if (ids.length === 0) return [];
    const rows = (await dbx.execute(sql`
      SELECT d.id AS destination_id, f.id, f.name FROM forms f, unnest(f.signup_destination_ids) AS d(id)
      WHERE f.archived_at IS NULL AND d.id IN ${[...ids]} ORDER BY f.name, f.id`)) as unknown as Array<{ destination_id: string; id: string; name: string }>;
    return rows.map((r) => ({ destinationId: r.destination_id, label: `Form sign-ups: ${r.name}`, href: `/forms/${r.id}` }));
  },
  removeRefusal: async () => null,
};
