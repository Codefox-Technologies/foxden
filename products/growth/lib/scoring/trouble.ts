import { and, eq, lt, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { scoreModels } from "@/lib/db/schema";
import { tellManagers } from "@/lib/notifications/tell";
import { queueScoringOfPast, settleScoringCursor } from "./rescore";

/** How long a version's scoring of the past may stand with no job left before it is taken as stopped. */
export const STALE_SCORING_MS = 6 * 3_600_000;
const BEHIND_MS = 30 * 60_000;

/**
 * An earlier version never goes live again: that would undo Turn scoring off, or a narrowing a person chose. One that
 * turns scoring off has its clear queued again (stopping always goes through), and one with rules scores from now on.
 */
export async function scoringOfPastFailed(db: Db, version: number, now: Date = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const [failed] = await tx
      .select()
      .from(scoreModels)
      .where(and(eq(scoreModels.version, version), eq(scoreModels.state, "live")))
      .for("update");
    if (!failed) return;
    if (failed.clear) {
      await queueScoringOfPast(tx, failed, null);
      await tellManagers(tx, {
        topic: "trouble",
        tone: "danger",
        title: `Turning scoring off under version ${version} has not finished: its clearing is tried again`,
        body: "Scoring stays off. Every point and score, and the scores sent to Fennec, are cleared once it goes through.",
        href: "/scores",
        groupKey: `scoring:failed:${version}`,
      });
      return;
    }
    const [before] = await tx
      .select({ version: scoreModels.version })
      .from(scoreModels)
      .where(and(eq(scoreModels.state, "old"), lt(scoreModels.version, version)))
      .limit(1);
    // The pass goes on from when its scoring of the past began: what was written before then is never read again, so the
    // earlier rules' points are never doubled.
    await tx.execute(sql`UPDATE score_models SET progress = NULL WHERE id = ${failed.id}`);
    if (failed.progress?.started_at) await settleScoringCursor(tx, failed.progress.started_at);
    await tellManagers(tx, {
      topic: "trouble",
      tone: "danger",
      title: `Scoring the past under version ${version} failed: its rules score from now on`,
      body: before
        ? "Points are given for what people do from now on; the past days it was scoring may be only partly scored. Publish the rules again to try once more."
        : "Points are given for what people do from now on. Publish the rules again with past days to score them.",
      href: "/scores",
      groupKey: `scoring:failed:${version}`,
    });
  });
}

export async function scoringHealth(db: Db, now: Date = new Date()): Promise<void> {
  const [live] = await db.execute<{ version: number; stale: boolean; jobs: boolean }>(sql`
    SELECT m.version, (m.progress->>'started_at')::timestamptz <= ${new Date(now.getTime() - STALE_SCORING_MS).toISOString()}::timestamptz AS stale,
      EXISTS (SELECT 1 FROM job_outbox j WHERE j.kind IN ('scoring.backfill', 'scoring.rescore') AND j.status IN ('pending', 'running', 'failed')) AS jobs
    FROM score_models m WHERE m.state = 'live' AND m.progress IS NOT NULL`);
  if (live && live.stale && !live.jobs) {
    await scoringOfPastFailed(db, live.version, now);
    return;
  }
  const [cursor] = await db.execute<{ at: Date | null }>(sql`SELECT at FROM activity_cursors WHERE name = 'scoring'`);
  if (cursor?.at && now.getTime() - new Date(cursor.at).getTime() >= BEHIND_MS) {
    await tellManagers(db, {
      topic: "trouble",
      tone: "warning",
      title: "Scoring is more than 30 minutes behind",
      body: "What people did in the last half hour has not been given points yet, so a journey on the score may start late. It catches up by itself; if it does not, the scoring of the past may be stuck.",
      href: "/scores",
      groupKey: `scoring:behind:${now.toISOString().slice(0, 10)}`,
    });
  }
}
