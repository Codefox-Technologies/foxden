import { callAi } from "@/lib/db/schema/ai";
import type { Decision } from "@/lib/engine/decide";
import { judge } from "./facts";
import { aiOutbox, AI_MAX_ATTEMPTS } from "./jobs";
import { lockAiPolicyShared } from "./policy";

/**
 * The AI verdict on one recording segment, inside the import's own leased decision (plan 05 A1): the same transaction
 * that says `recording.imported` (or `recording.import_failed`) writes the segment's `call_ai` row — queued with its
 * `ai.transcribe` job, or excluded with its reason — and one event that carries the verdict and never a word of the
 * call. Nothing is sent anywhere from here; the job runs later, beside the tick.
 *
 * The facts are read under the tenant's AI-policy lock (shared), so a policy save cannot slip between the verdict and
 * its commit: a save that switches AI off either sees this row and excludes it, or is seen by it.
 */
export interface SegmentFacts { segmentId: string; recordingId: string }
type Scope = { tenantId: string; clientId: string; interactionId: string };

export async function decideAi(d: Decision, scope: Scope, s: SegmentFacts): Promise<void> {
  const { tx } = d;
  await lockAiPolicyShared(tx, scope.tenantId);
  // The segment row is already updated in this transaction, so `judge` reads the import's own verdict on the audio.
  // Speech is not measured here (review 7b I2: no extra pass over the audio on the engine's thread): the job's worker
  // measures it, and the job judges again before anything is sent.
  const judged = await judge(tx, s.segmentId);
  if (!judged) return;
  const { verdict } = judged;
  const ids = { recordingId: s.recordingId, segmentId: s.segmentId };
  if (!verdict.eligible) {
    const written = await tx.insert(callAi).values({ segmentId: s.segmentId, ...scope, state: "excluded", excludedReason: verdict.reason })
      .onConflictDoNothing().returning({ segmentId: callAi.segmentId });
    if (written.length) await d.event("ai.excluded", { ...ids, reason: verdict.reason }, scope);
    return;
  }
  const jobId = await aiOutbox.enqueueJob(tx, "ai.transcribe", { segmentId: s.segmentId, ownershipGeneration: 1 },
    { idempotencyKey: `ai.transcribe:${s.segmentId}:1`, maxAttempts: AI_MAX_ATTEMPTS });
  if (!jobId) return; // Already decided: the import's decision never runs twice for a segment, and this keeps it so.
  await tx.insert(callAi).values({ segmentId: s.segmentId, ...scope, state: "queued", jobId });
  await d.event("ai.queued", { ...ids, jobId, ownershipGeneration: 1 }, scope);
}
