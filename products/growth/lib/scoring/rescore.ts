import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import type { ScoringProgress } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import type { scoreModels } from "@/lib/db/schema";
import { FEED_SOURCES, sourcePage } from "./activity/feed";
import { writeActivity } from "./activity/record";
import { awardRules, awardUnreadBackfill, deleteScores, recompute, scoredPeople, SCORE_PAGE, scoringLock } from "./engine";
import { liveModel } from "./live";
import type { ScoreModel } from "./model";

/**
 * Each page is a transaction of its own under the scoring lock, so a crash resumes at the page and the feed's scoring
 * pass waits. A person's manual points are kept. Its crossings are quiet: a rescore never starts a journey. A page
 * that finds a newer version live stops.
 */

type ModelRow = typeof scoreModels.$inferSelect;
export const BACKFILL_MONTHS = 13;
const RECOMPUTE_PAGE = 2_000;

/**
 * `run` names one scoring of the past (when it started), in every job key, so a version scored again queues its own
 * pages, never another run's.
 */
type Payload =
  | { phase: "backfill"; version: number; source: number; since: string; at?: string; seq?: string }
  | { phase: "award"; version: number; from: string; run?: string; at?: string; id?: string }
  | { phase: "recompute"; version: number; run?: string; after?: string | null }
  | { phase: "clear"; version: number };

const setProgress = (tx: Tx, version: number, progress: ScoringProgress | null) =>
  tx.execute(sql`UPDATE score_models SET progress = ${progress ? JSON.stringify(progress) : null}::jsonb WHERE version = ${version} AND state = 'live'`);

async function progressOf(tx: Tx, version: number): Promise<ScoringProgress | null> {
  const [row] = await tx.execute<{ progress: ScoringProgress | null }>(sql`SELECT progress FROM score_models WHERE version = ${version}`);
  return row?.progress ?? null;
}

const queue = (tx: Tx, payload: Payload, key: string) => enqueueJob(tx, payload.phase === "backfill" ? "scoring.backfill" : "scoring.rescore", payload as unknown as Record<string, unknown>, { idempotencyKey: key });

export async function queueScoringOfPast(tx: Tx, row: ModelRow, previous: ModelRow | null): Promise<void> {
  const now = new Date();
  const days = row.rescoreDays ?? 0;
  const started = now.toISOString();
  if (row.clear) {
    await setProgress(tx, row.version, { phase: "recompute", days: 0, done: 0, total: 0, started_at: started });
    return void (await queue(tx, { phase: "clear", version: row.version }, `scoring.clear:${row.id}:${started}`));
  }
  if (!previous) {
    await setProgress(tx, row.version, { phase: "backfill", days, done: 0, total: FEED_SOURCES.length, started_at: started });
    const since = new Date(now.getTime());
    since.setUTCMonth(since.getUTCMonth() - BACKFILL_MONTHS);
    return void (await queue(tx, { phase: "backfill", version: row.version, source: 0, since: since.toISOString() }, `scoring.backfill:${row.id}:0:start`));
  }
  await startRescore(tx, row.version, days, row.publishedAt ?? now, now);
}

export async function startRescore(tx: Tx, version: number, days: number, publishedAt: Date, now: Date): Promise<void> {
  const started = now.toISOString();
  if (days > 0) {
    const from = new Date(publishedAt.getTime() - days * 86_400_000).toISOString();
    const [n] = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM contact_activity WHERE at >= ${from}::timestamptz`);
    await setProgress(tx, version, { phase: "award", days, done: 0, total: n?.n ?? 0, started_at: started });
    await queue(tx, { phase: "award", version, from, run: started }, `scoring.rescore:${version}:${started}:award:start`);
    return;
  }
  // From now on: the pass goes on from the publish itself, so nothing written since (live or back-filled) is missed.
  await startRecompute(tx, version, 0, publishedAt.toISOString());
}

async function startRecompute(tx: Tx, version: number, days: number, started: string): Promise<void> {
  const [n] = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM contacts c
    WHERE EXISTS (SELECT 1 FROM contact_scores s WHERE s.contact_id = c.id) OR EXISTS (SELECT 1 FROM point_awards p WHERE p.contact_id = c.id)`);
  await setProgress(tx, version, { phase: "recompute", days, done: 0, total: n?.n ?? 0, started_at: started });
  await queue(tx, { phase: "recompute", version, run: started }, `scoring.rescore:${version}:${started}:recompute:start`);
}

/** Its overlap never reads again what was written before then: that scoring read it. */
export async function settleScoringCursor(tx: Tx, started: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO activity_cursors (name, at) VALUES ('scoring', ${started}::timestamptz)
    ON CONFLICT (name) DO UPDATE SET at = greatest(activity_cursors.at, EXCLUDED.at), seq = NULL`);
  await tx.execute(sql`
    INSERT INTO activity_cursors (name, at) VALUES ('scoring_settled', ${started}::timestamptz)
    ON CONFLICT (name) DO UPDATE SET at = greatest(activity_cursors.at, EXCLUDED.at), seq = NULL`);
}

export async function runScoringOfPast(db: Db, raw: Record<string, unknown>, now: Date = new Date(), job: { attempts: number; maxAttempts: number } | null = null): Promise<void> {
  try {
    await scoringPage(db, raw, now);
  } catch (err) {
    if (!job || job.attempts < job.maxAttempts) throw err;
    console.error(`[scoring] version ${String(raw.version)}'s scoring of the past failed for good:`, err instanceof Error ? err.message : err);
    await (await import("./trouble")).scoringOfPastFailed(db, Number(raw.version), now);
  }
}

async function scoringPage(db: Db, raw: Record<string, unknown>, now: Date): Promise<void> {
  const p = raw as unknown as Payload;
  await db.transaction(async (tx) => {
    const live = await liveModel(tx);
    // A newer version is live: its own scoring took over.
    if (!live || live.version !== p.version) return;
    if (!(await scoringLock(tx))) {
      // Another writer holds the lock for a moment: this same page again shortly.
      await enqueueJob(tx, p.phase === "backfill" ? "scoring.backfill" : "scoring.rescore", raw, { runAt: new Date(now.getTime() + 5_000), idempotencyKey: `scoring.retry:${JSON.stringify(raw)}:${now.getTime()}` });
      return;
    }
    const progress = await progressOf(tx, p.version);
    switch (p.phase) {
      case "backfill":
        return backfillPage(tx, p, live.floor, progress, now);
      case "award":
        return awardPage(tx, p, live.model, progress, now);
      case "recompute":
        return recomputePage(tx, p, live.model, progress, now);
      case "clear":
        await tx.execute(sql`DELETE FROM point_awards`);
        // Fennec is owed a clear of each score it was sent.
        await deleteScores(tx, sql`TRUE`);
        await tx.execute(sql`DELETE FROM score_dirty`);
        await setProgress(tx, p.version, null);
        return;
    }
  });
}

async function backfillPage(tx: Tx, p: Extract<Payload, { phase: "backfill" }>, floor: Date, progress: ScoringProgress | null, now: Date): Promise<void> {
  const from = p.at && p.seq ? { after: { at: p.at, seq: p.seq } } : { since: p.since };
  const page = await sourcePage(tx, p.source, from, SCORE_PAGE);
  await writeActivity(
    tx,
    page.rows.map((row) => ({ ...row, live: false, countOver: false })),
  );
  if (page.full) {
    await queue(tx, { ...p, at: page.last!.at, seq: page.last!.seq }, `scoring.backfill:${p.version}:${p.source}:${page.last!.at}:${page.last!.seq}`);
    return;
  }
  if (p.source + 1 < FEED_SOURCES.length) {
    if (progress) await setProgress(tx, p.version, { ...progress, done: p.source + 1 });
    await queue(tx, { phase: "backfill", version: p.version, source: p.source + 1, since: p.since }, `scoring.backfill:${p.version}:${p.source + 1}:start`);
    return;
  }
  const days = progress?.days ?? 0;
  await startRescore(tx, p.version, days, new Date(floor.getTime() + days * 86_400_000), now);
}

async function awardPage(tx: Tx, p: Extract<Payload, { phase: "award" }>, model: ScoreModel, progress: ScoringProgress | null, now: Date): Promise<void> {
  if (!p.at) await tx.execute(sql`DELETE FROM point_awards WHERE at >= ${p.from}::timestamptz AND rule_id IS NOT NULL`);
  const after = p.at && p.id ? sql`(a.at, a.id) > (${p.at}::timestamptz, ${p.id}::bigint)` : sql`a.at >= ${p.from}::timestamptz`;
  const page = [
    ...(await tx.execute<{ at: string; id: string }>(sql`
      SELECT to_char(a.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, a.id::text AS id FROM contact_activity a WHERE ${after} ORDER BY a.at, a.id LIMIT ${SCORE_PAGE}`)),
  ];
  const last = page.at(-1);
  if (last) await awardRules(tx, model, p.version, sql`${after} AND (a.at, a.id) <= (${last.at}::timestamptz, ${last.id}::bigint)`);
  if (progress) await setProgress(tx, p.version, { ...progress, done: progress.done + page.length });
  if (page.length === SCORE_PAGE) {
    await queue(tx, { ...p, at: last!.at, id: last!.id }, `scoring.rescore:${p.version}:${p.run ?? ""}:award:${last!.at}:${last!.id}`);
    return;
  }
  await startRecompute(tx, p.version, progress?.days ?? 0, progress?.started_at ?? now.toISOString());
}

async function recomputePage(tx: Tx, p: Extract<Payload, { phase: "recompute" }>, model: ScoreModel, progress: ScoringProgress | null, now: Date): Promise<void> {
  const ids = await scoredPeople(tx, p.after ?? null, RECOMPUTE_PAGE);
  // Worked out here from the points as they are now, so their marks go first, as the pass's own recompute takes them.
  if (ids.length) await tx.execute(sql`DELETE FROM score_dirty WHERE contact_id IN (SELECT value FROM json_array_elements_text(${JSON.stringify(ids)}::json))`);
  await recompute(tx, ids, model, p.version, now, () => true);
  if (ids.length === RECOMPUTE_PAGE) {
    if (progress) await setProgress(tx, p.version, { ...progress, done: progress.done + ids.length });
    await queue(tx, { phase: "recompute", version: p.version, run: p.run, after: ids.at(-1)! }, `scoring.rescore:${p.version}:${p.run ?? ""}:recompute:${ids.at(-1)}`);
    return;
  }
  // The pass goes on from when this version's scoring of the past began: what was written before, the rescore read, and
  // a join's back-filled visits the pass had not read yet are given their points now.
  if (progress?.started_at) {
    await awardUnreadBackfill(tx, model, p.version, progress.started_at, now);
    await settleScoringCursor(tx, progress.started_at);
  }
  await setProgress(tx, p.version, null);
}
