import { sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { CELL } from "./query";

/**
 * A row is closed once nothing has reached it for 45 minutes (a visit ends after 30 idle minutes, and the flush may
 * hold a step for seconds). Each is marked `digested` in the same transaction, so a row committed late is still read,
 * and never twice.
 */

const J = (v: unknown) => JSON.stringify(v);
export const DIGEST = { closedAfterMs: 45 * 60_000, batch: 2_000, everyMs: 5 * 60_000, trailingMs: 86_400_000 } as const;

export async function runDigest(db: Db, now = new Date()): Promise<{ remembered: number; rows: number }> {
  const remembered = await rememberedRows(db, now);
  let rows = 0;
  for (;;) {
    const n = await digestBatch(db, now);
    rows += n;
    if (n < DIGEST.batch) break;
  }
  return { remembered, rows };
}

/** Day number 0: not a day's code. */
export async function rememberedRows(db: Db, now: Date): Promise<number> {
  const closed = new Date(now.getTime() - DIGEST.closedAfterMs).toISOString();
  return db.transaction(async (tx) => {
    const [cursor] = await tx.execute<{ last_at: Date | null }>(sql`SELECT last_at FROM analytics_cursors WHERE name = 'visits' FOR UPDATE`);
    const from = cursor?.last_at ? new Date(new Date(cursor.last_at).getTime() - DIGEST.trailingMs).toISOString() : null;
    const made = await tx.execute<{ last_at: Date }>(sql`
      INSERT INTO site_visit_rows (site_id, day, day_number, started_at, last_at, host, entry, exit, paths, path_secs, actions, action_secs,
                                   pages, seconds, bounced, source, medium, campaign, content, term, referrer_host, click_kind, device, browser, os, visit_id)
      SELECT v.site_id, (v.started_at AT TIME ZONE 'UTC')::date, 0, v.started_at, v.last_at, v.landing_host, v.landing_path,
             coalesce(v.paths[cardinality(v.paths)], v.landing_path), v.paths, v.path_secs,
             coalesce(a.names, '{}'), coalesce(a.secs, '{}'), v.pages, greatest(0, extract(epoch FROM v.last_at - v.started_at))::int,
             v.pages <= 1 AND a.names IS NULL, v.source, v.medium, v.campaign, v.content, v.term, v.referrer_host, v.click_kind, v.device, v.browser, v.os, v.id
      FROM site_visits v
      JOIN tracked_sites s ON s.id = v.site_id AND s.views_only
      LEFT JOIN LATERAL (
        SELECT array_agg(te.name ORDER BY te.at, te.id) AS names, array_agg(greatest(0, extract(epoch FROM te.at - v.started_at))::int ORDER BY te.at, te.id) AS secs
        FROM tracked_events te WHERE te.visit_id = v.id
      ) a ON true
      WHERE v.last_at < ${closed}::timestamptz ${from ? sql`AND v.last_at >= ${from}::timestamptz` : sql``}
        AND NOT EXISTS (SELECT 1 FROM site_visit_rows r WHERE r.visit_id = v.id)
      RETURNING last_at`);
    const latest = [...made].reduce<number>((m, r) => Math.max(m, new Date(r.last_at).getTime()), 0);
    // The cursor never moves back, and the next run reads from a day before it, so a late commit is not missed.
    const [{ newest }] = (await tx.execute<{ newest: Date | null }>(sql`
      SELECT max(v.last_at) AS newest FROM site_visits v JOIN tracked_sites s ON s.id = v.site_id AND s.views_only WHERE v.last_at < ${closed}::timestamptz`)) as unknown as [{ newest: Date | null }];
    const to = Math.max(latest, newest ? new Date(newest).getTime() : 0);
    if (to)
      await tx.execute(sql`
        INSERT INTO analytics_cursors (name, last_at, updated_at) VALUES ('visits', ${new Date(to).toISOString()}::timestamptz, now())
        ON CONFLICT (name) DO UPDATE SET last_at = greatest(analytics_cursors.last_at, EXCLUDED.last_at), updated_at = now()`);
    return [...made].length;
  });
}

export async function digestBatch(db: Db, now: Date): Promise<number> {
  const closed = new Date(now.getTime() - DIGEST.closedAfterMs).toISOString();
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ id: number }>(sql`
      SELECT r.id FROM site_visit_rows r
      WHERE NOT r.digested AND r.last_at < ${closed}::timestamptz ORDER BY r.last_at, r.id LIMIT ${DIGEST.batch} FOR UPDATE SKIP LOCKED`);
    const list = [...rows];
    if (!list.length) return 0;
    await addCells(tx, list.map((r) => r.id));
    await tx.execute(sql`UPDATE site_visit_rows SET digested = true WHERE id IN (SELECT value::bigint FROM json_array_elements_text(${J(list.map((r) => r.id))}::json))`);
    return list.length;
  });
}

/**
 * In the transaction that marks them read. Cells are taken in primary-key order, so two digest batches side by side
 * never deadlock.
 */
async function addCells(dbx: DbOrTx, ids: ReadonlyArray<number | string>): Promise<void> {
  if (!ids.length) return;
  await dbx.execute(sql`
    INSERT INTO site_visit_cells AS c (site_id, day, cell, source, medium, campaign, content, term, referrer_host, click_kind, country, region, device, browser, os, visits, bounces, seconds, pages, numbers)
    SELECT r.site_id, r.day, ${CELL}, r.source, r.medium, r.campaign, r.content, r.term, r.referrer_host, r.click_kind, r.country, r.region, r.device, r.browser, r.os,
           count(*), count(*) FILTER (WHERE r.bounced), sum(r.seconds), sum(r.pages), array_agg(DISTINCT r.day_number ORDER BY r.day_number)
    FROM site_visit_rows r WHERE r.id IN (SELECT value::bigint FROM json_array_elements_text(${J(ids)}::json))
    GROUP BY r.site_id, r.day, r.source, r.medium, r.campaign, r.content, r.term, r.referrer_host, r.click_kind, r.country, r.region, r.device, r.browser, r.os
    ORDER BY 1, 2, 3
    ON CONFLICT (site_id, day, cell) DO UPDATE SET visits = c.visits + EXCLUDED.visits, bounces = c.bounces + EXCLUDED.bounces, seconds = c.seconds + EXCLUDED.seconds,
      pages = c.pages + EXCLUDED.pages, numbers = ARRAY(SELECT DISTINCT x FROM unnest(c.numbers || EXCLUDED.numbers) AS u(x) ORDER BY x)`);
}

export async function runDigestJob(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await runDigest(db, now).catch((err: unknown) => console.error("analytics: the digest failed", err));
  await enqueueNextRun(db, "analytics.digest", jobId, new Date(now.getTime() + DIGEST.everyMs));
}

export async function enqueueDigestOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "analytics.digest", `analytics.digest:boot:${new Date().toISOString().slice(0, 13)}`);
}
