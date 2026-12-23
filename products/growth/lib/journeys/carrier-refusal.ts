import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { journeys } from "@/lib/db/schema";
import { JOURNEY_REFUSE } from "./words";

/**
 * A journey's email (a carrier, `./carriers.ts`) is a campaign row, but it is controlled only through its journey:
 * the campaign controls refuse one. The campaign modules import this file, so it imports none of them.
 */
export async function carrierRefusal(dbx: DbOrTx, row: { journeyId: string | null }): Promise<Refused | null> {
  if (!row.journeyId) return null;
  const [j] = await dbx.select({ name: journeys.name }).from(journeys).where(eq(journeys.id, row.journeyId)).limit(1);
  return { error: JOURNEY_REFUSE.carrier(j?.name ?? "that is no longer here") };
}
