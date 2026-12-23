import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { CELL } from "./query";

/**
 * A row changed after it was counted (a hand fix, a restore of one table) would leave the rollup wrong for good. A
 * rebuild takes SHARE ROW EXCLUSIVE on the table: the digest's additions wait and add on top afterwards, which is
 * right, since a row they add was not yet digested when the rebuild read. It never locks the rows, so it never waits
 * on the digest.
 */

export interface DayRange {
  from: string;
  to: string;
}

export async function rebuildSiteDays(db: Db, siteId: string, range: DayRange): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE site_visit_cells IN SHARE ROW EXCLUSIVE MODE`);
    await tx.execute(sql`DELETE FROM site_visit_cells WHERE site_id = ${siteId} AND day BETWEEN ${range.from}::date AND ${range.to}::date`);
    const cells = await tx.execute<{ n: number }>(sql`
      INSERT INTO site_visit_cells (site_id, day, cell, source, medium, campaign, content, term, referrer_host, click_kind, country, region, device, browser, os, visits, bounces, seconds, pages, numbers)
      SELECT r.site_id, r.day, ${CELL}, r.source, r.medium, r.campaign, r.content, r.term, r.referrer_host, r.click_kind, r.country, r.region, r.device, r.browser, r.os,
             count(*), count(*) FILTER (WHERE r.bounced), sum(r.seconds), sum(r.pages), array_agg(DISTINCT r.day_number ORDER BY r.day_number)
      FROM site_visit_rows r WHERE r.digested AND r.site_id = ${siteId} AND r.day BETWEEN ${range.from}::date AND ${range.to}::date
      GROUP BY r.site_id, r.day, r.source, r.medium, r.campaign, r.content, r.term, r.referrer_host, r.click_kind, r.country, r.region, r.device, r.browser, r.os
      RETURNING 1 AS n`);
    return [...cells].length;
  });
}

export async function rebuildYesterday(db: Db, now: Date): Promise<number> {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 86_400_000).toISOString().slice(0, 10);
  const range = { from: day, to: day };
  let written = 0;
  const sites = await db.execute<{ site_id: string }>(sql`SELECT DISTINCT site_id FROM site_visit_cells WHERE day = ${day}::date UNION SELECT id FROM tracked_sites`);
  for (const s of sites) written += await rebuildSiteDays(db, s.site_id, range);
  return written;
}
