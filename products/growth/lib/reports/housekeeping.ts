import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { Housekeeping } from "@/lib/ops/housekeeping";

async function sweepLinks(db: Db, now: Date): Promise<number> {
  const done = await db.execute<{ id: string }>(sql`DELETE FROM report_links WHERE expires_at < ${now.toISOString()}::timestamptz RETURNING id`);
  return [...done].length;
}

/** Their links and days go with a report. */
async function sweepArchived(db: Db, now: Date): Promise<number> {
  const cut = sql`${now.toISOString()}::timestamptz - interval '25 months'`;
  const r = await db.execute<{ id: string }>(sql`DELETE FROM reports WHERE state = 'archived' AND archived_at < ${cut} RETURNING id`);
  const b = await db.execute<{ id: string }>(sql`DELETE FROM boards WHERE state = 'archived' AND archived_at < ${cut} RETURNING id`);
  return [...r].length + [...b].length;
}

export const reportsHousekeeping: readonly Housekeeping[] = [
  { name: "mailed report CSV links past their 14 days", run: sweepLinks },
  { name: "reports and boards 25 months after they were archived", run: sweepArchived },
];
