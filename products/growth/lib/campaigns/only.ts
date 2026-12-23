import { sql, type SQL } from "drizzle-orm";
import { campaigns } from "@/lib/db/schema";

/**
 * A journey sends each of its emails through a campaign row of its own (a carrier, `journey_id` set): every list or
 * count of campaigns a person made must call this to leave carriers out. A list that must show carriers too (a
 * contact's emails, Fennec's timeline) does not. `alias` is the table's alias in a raw query.
 */
export function onlyCampaigns(alias?: string): SQL {
  return alias ? sql`${sql.raw(alias)}.journey_id IS NULL` : sql`${campaigns.journeyId} IS NULL`;
}
