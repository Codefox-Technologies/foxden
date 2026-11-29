import { and, arrayOverlaps, eq, inArray } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { aiRuns, responses, type AiFeature } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/**
 * §10's deletion reach for AI artifacts. An AiRun holds respondent-derived
 * output and the ids it was built from, so erasing a response must erase every
 * artifact that cites it — this is the one place that knows how.
 *
 * Called from inside hardDeleteResponses (covering both the retention and
 * tombstone sweeps) AND from the test-mode purge, which deletes responses by
 * its own path and would otherwise strand artifacts citing purged rows.
 */
export async function deleteAiRunsCiting(tx: DbOrTx, responseIds: string[]): Promise<number> {
  if (responseIds.length === 0) return 0;
  const gone = await tx
    .delete(aiRuns)
    .where(arrayOverlaps(aiRuns.responseIds, responseIds))
    .returning({ id: aiRuns.id });
  return gone.length;
}

export interface AiRunKey {
  formId: string;
  feature: AiFeature;
  filterHash: string;
  responsesRevision: number;
  promptVersion: string;
}

/** A cached artifact, or null. Any bump to the revision or the prompt version
 *  silently retires every stale artifact — no sweep, no invalidation pass. */
export async function cachedRun<T>(key: AiRunKey): Promise<T | null> {
  const [row] = await db
    .select({ output: aiRuns.output })
    .from(aiRuns)
    .where(and(
      eq(aiRuns.formId, key.formId), eq(aiRuns.feature, key.feature),
      eq(aiRuns.filterHash, key.filterHash),
      eq(aiRuns.responsesRevision, key.responsesRevision),
      eq(aiRuns.promptVersion, key.promptVersion),
    ))
    .limit(1);
  return row ? (row.output as T) : null;
}

/**
 * Persist the artifact and its cost. On a unique-index collision another
 * request won the race with an equivalent artifact — return ours rather than
 * failing the user's request over a cache write.
 *
 * A cited response can be hard-deleted between the evidence fetch and this
 * insert, after §10's deleteAiRunsCiting sweep has already run — so re-check
 * the citations AFTER the insert and take the row back on any miss. The user
 * still gets their artifact; the cache never holds a row citing a deleted
 * response.
 */
export async function recordRun<T>(
  key: AiRunKey,
  detail: { model: string; tier: string; latencyMs: number; usage: { inputTokens: number; outputTokens: number } },
  responseIds: string[],
  output: T,
): Promise<T> {
  const written = await db.insert(aiRuns).values({
    id: newId("air"), ...key, responseIds,
    model: detail.model, tier: detail.tier,
    inputTokens: detail.usage.inputTokens, outputTokens: detail.usage.outputTokens,
    latencyMs: detail.latencyMs, output: output as object,
  }).onConflictDoNothing().returning({ id: aiRuns.id });

  if (written.length > 0 && responseIds.length > 0) {
    const present = await db.select({ id: responses.id })
      .from(responses)
      .where(inArray(responses.id, responseIds));
    if (present.length < new Set(responseIds).size) {
      await db.delete(aiRuns).where(eq(aiRuns.id, written[0].id));
    }
  }
  return output;
}
