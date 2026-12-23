import { lt } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { bounceReports } from "@/lib/db/schema";
import type { Housekeeping } from "@/lib/ops/housekeeping";

/** Long enough to see a pattern across a few campaigns. */
export const REPORTS_KEPT_DAYS = 90;

async function sweepReports(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(bounceReports).where(lt(bounceReports.receivedAt, new Date(now.getTime() - REPORTS_KEPT_DAYS * 86_400_000))).returning({ id: bounceReports.id });
  return gone.length;
}

export const deliveryHousekeeping: readonly Housekeeping[] = [{ name: "what came back, past 90 days", run: sweepReports }];
