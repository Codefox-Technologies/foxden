import { and, lt, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { complianceApplications, complianceAsks, complianceKept } from "@/lib/db/schema";
import type { Housekeeping } from "@/lib/ops/housekeeping";

const DAYS = 90;
const before = (now: Date) => new Date(now.getTime() - DAYS * 86_400_000);

/** An erase asked for and answered more than 90 days ago is deleted; its activity entries are kept. */
async function sweepAnsweredAsks(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(complianceAsks).where(and(ne(complianceAsks.state, "waiting"), lt(complianceAsks.answeredAt, before(now)))).returning({ id: complianceAsks.id });
  return gone.length;
}

/** What a preset took from what was kept goes 90 days after it was applied, as it was promised when presets could be undone. */
async function sweepKept(db: Db, now: Date): Promise<number> {
  const gone = await db
    .delete(complianceKept)
    .where(sql`${complianceKept.applicationId} IN (SELECT ${complianceApplications.id} FROM ${complianceApplications} WHERE ${lt(complianceApplications.appliedAt, before(now))} OR ${complianceApplications.undoneAt} IS NOT NULL)`)
    .returning({ id: complianceKept.itemId });
  return gone.length;
}

export const complianceHousekeeping: readonly Housekeeping[] = [
  { name: "compliance.answered_asks", run: sweepAnsweredAsks },
  { name: "compliance.kept", run: sweepKept },
];
