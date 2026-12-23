import { sql } from "drizzle-orm";
import { bookingOn } from "@/lib/booking/people";
import type { DbOrTx } from "@/lib/db/client";
import { capeLinked } from "@/lib/outbound/links";
import { corsacConnection } from "@/lib/studio/corsac/client";
import type { SuiteTriggerLinks } from "./kinds/suite";

export const suiteTriggerLinks = (): SuiteTriggerLinks => ({ arctic: bookingOn(), cape: capeLinked(), corsac: corsacConnection() !== null });

export async function callOutcomesSeen(dbx: DbOrTx): Promise<string[]> {
  if (!capeLinked()) return [];
  const rows = (await dbx.execute(sql`
    SELECT s.outcome ->> 'call' AS key FROM enrolment_steps s
    WHERE s.kind = 'call' AND s.state = 'done' AND s.done_via = 'system' AND s.outcome ->> 'call_id' IS NOT NULL AND s.outcome ->> 'call' IS NOT NULL
    GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 50`)) as unknown as Array<{ key: string }>;
  return rows.map((r) => r.key);
}
