import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { journeyEnrolments, type ExitReason } from "@/lib/db/schema";
import { enrolmentEnded } from "@/lib/outgoing-events/journeys";
import { skipQueued } from "../carriers";

/**
 * In the same transaction their email still queued is skipped (one a worker is handing over at that moment still
 * goes). An enrolment already ended changes nothing.
 */
export async function endEnrolment(
  tx: Tx,
  e: { id: string; contactId: string; carrierId: string | null; endedAt?: Date | null },
  reason: ExitReason,
  opts: { now: Date; by?: string | null; detail?: string | null },
): Promise<boolean> {
  if (e.endedAt) return false;
  const [ended] = await tx
    .update(journeyEnrolments)
    .set({
      state: reason === "finished" ? "done" : "left",
      endedAt: opts.now,
      exitReason: reason,
      exitDetail: opts.detail ?? null,
      endedBy: opts.by ?? null,
      stepId: null,
      waitingOn: null,
      nextRunAt: null,
      carrierId: null,
      lastError: null,
    })
    .where(and(eq(journeyEnrolments.id, e.id), isNull(journeyEnrolments.endedAt)))
    .returning({ id: journeyEnrolments.id });
  if (!ended) return false;
  if (e.carrierId) await skipQueued(tx, e.carrierId, e.contactId, opts.now);
  if (reason === "finished" || reason === "goal") await enrolmentEnded(tx, e, reason, opts.now);
  return true;
}
