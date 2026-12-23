import { sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";

/**
 * `mention_days` for today and yesterday (UTC), recomputed in one transaction, so a run repeated gives the same rows.
 * Earlier days keep their counts when the rows they came from are swept.
 */
export const ROLLUP_EVERY_MS = 15 * 60_000;
const DAY_MS = 86_400_000;

export async function enqueueRollupOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "listening.rollup", "listening.rollup:boot");
}

export async function rollUpDays(db: Db, now: Date = new Date()): Promise<number> {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  return rollUpRange(db, new Date(today - DAY_MS), new Date(today + DAY_MS));
}

export async function rollUpRange(db: Db, from: Date, to: Date): Promise<number> {
  return db.transaction(async (tx) => {
    // Two runs at once wait for each other instead of colliding on the key.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('listening.rollup'))`);
    await tx.execute(sql`DELETE FROM mention_days WHERE day >= ${from.toISOString().slice(0, 10)}::date AND day < ${to.toISOString().slice(0, 10)}::date`);
    const rows = await tx.execute(sql`
      INSERT INTO mention_days (day, watch_item_id, source, mentions, positive, neutral, negative, mixed, off_topic, read, set_by_person, sampled)
      SELECT (m.heard_at AT TIME ZONE 'UTC')::date, w.id, m.source,
             count(*)::int,
             count(*) FILTER (WHERE m.mood = 'positive' AND (m.mood_about = w.id OR m.mood_about IS NULL))::int,
             count(*) FILTER (WHERE m.mood = 'neutral' AND (m.mood_about = w.id OR m.mood_about IS NULL))::int,
             count(*) FILTER (WHERE m.mood = 'negative' AND (m.mood_about = w.id OR m.mood_about IS NULL))::int,
             count(*) FILTER (WHERE m.mood = 'mixed' AND (m.mood_about = w.id OR m.mood_about IS NULL))::int,
             count(*) FILTER (WHERE m.mood = 'off_topic')::int,
             count(*) FILTER (WHERE m.mood IS NOT NULL AND (m.mood = 'off_topic' OR m.mood_about = w.id OR m.mood_about IS NULL))::int,
             count(*) FILTER (WHERE m.mood_by = 'person' AND (m.mood = 'off_topic' OR m.mood_about = w.id OR m.mood_about IS NULL))::int,
             coalesce(bool_or(m.sampled_out), false)
        FROM mentions m
        CROSS JOIN LATERAL unnest(m.watch_item_ids) AS w(id)
        JOIN watch_items wi ON wi.id = w.id
       WHERE m.heard_at >= ${from.toISOString()}::timestamptz AND m.heard_at < ${to.toISOString()}::timestamptz
       GROUP BY 1, 2, 3
      RETURNING day`);
    return rows.length;
  });
}

/**
 * A mood set on an older mention moves that day's moods, which the 15-minute chain, recounting only today and
 * yesterday, would never see.
 */
export async function rollUpMentions(db: Db, mentionIds: readonly string[]): Promise<number> {
  if (!mentionIds.length) return 0;
  const days = await db.execute<{ day: string }>(sql`
    SELECT DISTINCT to_char((heard_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day FROM mentions WHERE id IN (${sql.join(mentionIds.map((id) => sql`${id}`), sql`, `)})`);
  let rows = 0;
  for (const { day } of days) {
    const from = new Date(`${day}T00:00:00Z`);
    rows += await rollUpRange(db, from, new Date(from.getTime() + DAY_MS));
  }
  return rows;
}

export async function runRollup(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "listening.rollup", jobId, new Date(now.getTime() + ROLLUP_EVERY_MS));
  return rollUpDays(db, now);
}
