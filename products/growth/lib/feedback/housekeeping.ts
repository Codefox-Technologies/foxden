import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { Housekeeping } from "@/lib/ops/housekeeping";

/** A handle counts a day on the company's site and 30 days in a longer survey, so its row goes after 31. */
async function sweepKnownHandles(db: Db, now: Date): Promise<number> {
  const done = await db.execute<{ handle: string }>(sql`DELETE FROM known_handles WHERE made_at < ${now.toISOString()}::timestamptz - interval '31 days' RETURNING handle`);
  return [...done].length;
}

export const feedbackHousekeeping: readonly Housekeeping[] = [{ name: "email link handles past 31 days", run: sweepKnownHandles }];
