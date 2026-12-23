import { callAi } from "@/lib/db/schema/ai";
import type { Decision } from "@/lib/engine/decide";
import { judge } from "./facts";
import { aiOutbox, AI_MAX_ATTEMPTS } from "./jobs";
import { lockAiPolicyShared } from "./policy";

/**
 * The AI verdict on one segment, in the same transaction that says `recording.imported`. Nothing is sent from here, and the event
 * never carries a word of the call. The facts are read under the tenant's AI-policy lock (shared), so a policy save cannot slip
 * between the verdict and its commit.
 */
export interface SegmentFacts { segmentId: string; recordingId: string }
type Scope = { tenantId: string; clientId: string; interactionId: string };

export async function decideAi(d: Decision, scope: Scope, s: SegmentFacts): Promise<void> {
  const { tx } = d;
  await lockAiPolicyShared(tx, scope.tenantId);
  // The segment row is already updated in this transaction, so `judge` reads the import's own verdict. Speech is not
  // measured here: the job's worker does, and the job judges again before anything is sent.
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
