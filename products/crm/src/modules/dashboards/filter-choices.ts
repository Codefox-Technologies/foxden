import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";

/**
 * What the dashboard's campaign and industry filters offer (Bastian:
 * "trends and comparisons (periods, teams, regions, industries, campaigns,
 * lead sources)"): the values in use, most used first. A campaign is a call's
 * dialer campaign; an industry is the Vertical field of leads and companies.
 */
export async function filterChoices(db: DbOrTx): Promise<{ campaigns: string[]; industries: string[] }> {
  const [campaigns, industries] = await Promise.all([
    db.execute<{ v: string }>(sql`
      SELECT btrim(campaign) AS v FROM calls WHERE nullif(btrim(campaign), '') IS NOT NULL
      GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 50`),
    db.execute<{ v: string }>(sql`
      SELECT v FROM (
        SELECT btrim(vertical) AS v FROM leads WHERE nullif(btrim(vertical), '') IS NOT NULL
        UNION ALL SELECT btrim(vertical) FROM companies WHERE nullif(btrim(vertical), '') IS NOT NULL
      ) x GROUP BY v ORDER BY count(*) DESC, v LIMIT 50`),
  ]);
  return { campaigns: campaigns.map((r) => r.v), industries: industries.map((r) => r.v) };
}
