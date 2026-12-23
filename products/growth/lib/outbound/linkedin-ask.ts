import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { enrolments, sequences, sequenceVersions, type EnrolmentRow } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { SequenceDefinition } from "./definition";
import { moveOn } from "./engine/advance";
import type { Decision } from "./rules/decide";
import { RULE_WORDS } from "./words";

export const LINKEDIN_ASK_WAIT_MS = 3_600_000;

/**
 * The one ask goes by email, so while it waits for an answer the step waits too; when it has not gone yet the step is
 * skipped, never a card before the person said yes. The caller has the enrolment locked.
 */
export async function holdLinkedinForAsk(tx: DbOrTx, e: Pick<EnrolmentRow, "id" | "stepId" | "region" | "versionId" | "sequenceId">, decision: Extract<Decision, { answer: "wait" | "ask_once" }>, now: Date): Promise<void> {
  if (decision.answer === "wait") {
    await tx.update(enrolments).set({ nextAt: new Date(now.getTime() + LINKEDIN_ASK_WAIT_MS) }).where(eq(enrolments.id, e.id));
    return;
  }
  await tx.execute(sql`
    INSERT INTO enrolment_steps (id, enrolment_id, step_id, kind, state, due_at, skip_reason)
    VALUES (${newId("esr")}, ${e.id}, ${e.stepId}, 'linkedin', 'skipped', ${now.toISOString()}::timestamptz, ${RULE_WORDS.linkedinAskFirst})
    ON CONFLICT (enrolment_id, step_id) DO NOTHING`);
  const [v] = await tx.select({ definition: sequenceVersions.definition }).from(sequenceVersions).where(eq(sequenceVersions.id, e.versionId));
  const [s] = await tx.select({ timeZone: sequences.timeZone }).from(sequences).where(eq(sequences.id, e.sequenceId));
  if (v && s) await moveOn(tx, e, v.definition as SequenceDefinition, s.timeZone, now);
}
