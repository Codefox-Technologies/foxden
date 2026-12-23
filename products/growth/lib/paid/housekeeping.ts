import { lt, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { Db } from "@/lib/db/client";
import { adClicks, adConnectStates } from "@/lib/db/schema";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { CLICK_KEEP_DAYS } from "./clicks";
import { sweepWaits } from "./signup-hooks";
import { sweepSpend } from "./spend";

const DAY_MS = 86_400_000;

/** The longest window any platform takes a click is 90 days. */
async function sweepClicks(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(adClicks).where(lt(adClicks.seenAt, new Date(now.getTime() - CLICK_KEEP_DAYS * DAY_MS))).returning({ id: adClicks.id });
  return gone.length;
}

/** Removals owed through an account that no longer works are dropped after this, and counted. */
export const REMOVAL_KEEP_DAYS = 30;
async function sweepStuckRemovals(db: Db, now: Date): Promise<number> {
  const gone = (await db.execute(sql`
    DELETE FROM ad_audience_people p USING ad_accounts a, ad_connections c
    WHERE a.id = p.account_id AND c.id = a.connection_id AND p.removing
      AND p.removing_since < ${new Date(now.getTime() - REMOVAL_KEEP_DAYS * DAY_MS).toISOString()}::timestamptz
      AND (a.state = 'removed' OR c.state <> 'connected')
    RETURNING p.audience_id`)) as unknown as unknown[];
  if (gone.length) await writeAudit(db, { actor: { type: "system" }, action: "paid.removals_dropped", meta: { count: gone.length } });
  return gone.length;
}

async function sweepConnectStates(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(adConnectStates).where(lt(adConnectStates.createdAt, new Date(now.getTime() - DAY_MS))).returning({ nonce: adConnectStates.nonce });
  return gone.length;
}

export const paidHousekeeping: readonly Housekeeping[] = [
  { name: "ad click ids past 90 days", run: sweepClicks },
  { name: "ads answers of sign-ups never confirmed", run: sweepWaits },
  { name: "ad list removals a disconnected account could not make", run: sweepStuckRemovals },
  { name: "ad platform connect states a day old", run: sweepConnectStates },
  { name: "LinkedIn ad spend past a year", run: sweepSpend },
];
