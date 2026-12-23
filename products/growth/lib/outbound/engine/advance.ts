import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { enrolments, type EnrolmentRow } from "@/lib/db/schema";
import type { SequenceDefinition } from "../definition";
import { addBusinessDays, zoneFor } from "./window";

/**
 * Called in the transaction that settled the step, so a crash between the two never leaves a person stuck or a step
 * taken twice. `after_days` is business days in the person's zone.
 */
export async function moveOn(tx: DbOrTx, e: Pick<EnrolmentRow, "id" | "stepId" | "region">, def: SequenceDefinition, sequenceZone: string, at: Date): Promise<"next" | "finished"> {
  const i = def.steps.findIndex((s) => s.id === e.stepId);
  const next = i >= 0 ? def.steps[i + 1] : undefined;
  if (!next) {
    await tx.update(enrolments).set({ state: "finished", nextAt: null }).where(eq(enrolments.id, e.id));
    return "finished";
  }
  await tx
    .update(enrolments)
    .set({ stepId: next.id, nextAt: addBusinessDays(at, next.after_days, zoneFor(e.region, sequenceZone)) })
    .where(eq(enrolments.id, e.id));
  return "next";
}

/** Opens any LinkedIn message step of theirs that waits for it. */
export async function markConnected(tx: DbOrTx, enrolmentId: string, at: Date): Promise<void> {
  await tx.execute(sql`
    UPDATE enrolment_steps SET outcome = coalesce(outcome, '{}'::jsonb) || jsonb_build_object('connected', true, 'connected_at', ${at.toISOString()}::text)
    WHERE enrolment_id = ${enrolmentId} AND kind = 'linkedin' AND (outcome ->> 'message') IS NULL`);
  await tx.execute(sql`
    UPDATE enrolment_steps SET state = 'open', skip_reason = NULL
    WHERE enrolment_id = ${enrolmentId} AND kind = 'linkedin' AND state = 'due' AND (outcome ->> 'message') = 'true'`);
}
