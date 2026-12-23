import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { recompute, rescoring, scoringLock } from "./engine";
import { liveModel } from "./live";

/**
 * It never works on half-rebuilt points: while a version scores the past, or another writer holds the scoring lock,
 * it stops and comes back a few minutes later (`again`, from the person it reached). People marked `score_dirty` are
 * left to the pass: its recompute is quiet, while a band left here is a live `down` crossing.
 */

export const DECAY_PAGE = 5_000;
const DECAY_HOUR = 3;
export const DECAY_AGAIN_MS = 5 * 60_000;

export function nextDecayAt(now: Date): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), DECAY_HOUR));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

export async function decayScores(db: Db, now: Date = new Date(), from: string | null = null): Promise<{ people: number; stopped: { after: string | null } | null }> {
  let after = from;
  let people = 0;
  for (;;) {
    const page: { people: number; last: string | null; stopped?: true } = await db.transaction(async (tx) => {
      const live = await liveModel(tx);
      if (!live || live.model.half_life_days === null) return { people: 0, last: null };
      if (!(await scoringLock(tx)) || (await rescoring(tx))) return { people: 0, last: null, stopped: true };
      const rows = await tx.execute<{ contact_id: string }>(sql`
        SELECT DISTINCT s.contact_id FROM contact_scores s
        WHERE s.value <> 0 ${after ? sql`AND s.contact_id > ${after}` : sql``}
          AND NOT EXISTS (SELECT 1 FROM score_dirty d WHERE d.contact_id = s.contact_id)
        ORDER BY s.contact_id LIMIT ${DECAY_PAGE}`);
      const ids = [...rows].map((r) => r.contact_id);
      await recompute(tx, ids, live.model, live.version, now, () => false);
      return { people: ids.length, last: ids.at(-1) ?? null };
    });
    if (page.stopped) return { people, stopped: { after } };
    people += page.people;
    if (page.people < DECAY_PAGE || !page.last) return { people, stopped: null };
    after = page.last;
  }
}

export async function runDecay(jobId: string, payload: Record<string, unknown>, db: Db = getDb(), now = new Date()): Promise<void> {
  const again = payload.again === true;
  if (!again) await enqueueNextRun(db, "scoring.decay", jobId, nextDecayAt(now));
  const from = typeof payload.after === "string" ? payload.after : null;
  const run = await decayScores(db, now, from);
  if (run.stopped) {
    await enqueueJob(db, "scoring.decay", { again: true, ...(run.stopped.after ? { after: run.stopped.after } : {}) }, { runAt: new Date(now.getTime() + DECAY_AGAIN_MS), idempotencyKey: `scoring.decay:again:${jobId}` });
  }
}

export async function enqueueDecayOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "scoring.decay", `scoring.decay:boot:${new Date().toISOString().slice(0, 10)}`);
}
