import { and, eq, inArray, lte } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { enrolments, enrolmentSteps, outreachMailboxes, sequences, sequenceVersions } from "@/lib/db/schema";
import { ownsOrManages } from "../tasks";
import { ENGINE_WORDS, TASK_WORDS } from "../words";
import { moveOn } from "./advance";
import { IN_DOUBT_DECIDES_MS } from "./send";

/**
 * A message in doubt is never resent unchecked, so only a person resends one, with the same Message-ID, so a reader's
 * mail app files a second copy under the first.
 */

export async function sendInDoubtAgain(db: Db, by: User, stepRowId: string, now: Date = new Date()): Promise<Refused | { due: true }> {
  if (by.kind === "agent") return { error: ENGINE_WORDS.inDoubt };
  return db.transaction(async (tx) => {
    // While the engine still looks in Sent, nobody resends: a stale page would send it twice.
    const lookedUntil = new Date(now.getTime() - IN_DOUBT_DECIDES_MS);
    const [row] = await tx
      .update(enrolmentSteps)
      .set({ state: "due", claimedUntil: null, dueAt: now, skipReason: null })
      .where(and(eq(enrolmentSteps.id, stepRowId), eq(enrolmentSteps.state, "in_doubt"), lte(enrolmentSteps.inDoubtAt, lookedUntil)))
      .returning({ id: enrolmentSteps.id });
    if (!row) {
      const [still] = await tx.select({ id: enrolmentSteps.id }).from(enrolmentSteps).where(and(eq(enrolmentSteps.id, stepRowId), eq(enrolmentSteps.state, "in_doubt")));
      return { error: still ? ENGINE_WORDS.stillLooking : ENGINE_WORDS.notInDoubt };
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.step_sent_again", targetType: "enrolment_step", targetId: stepRowId });
    return { due: true as const };
  });
}

export async function skipStep(db: Db, by: User, stepRowId: string, now: Date = new Date()): Promise<Refused | { skipped: true }> {
  return db.transaction(async (tx) => {
    // The mailbox's owner, a manager, or a tool.
    const [whose] = await tx
      .select({ ownerId: outreachMailboxes.ownerId })
      .from(enrolmentSteps)
      .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
      .leftJoin(outreachMailboxes, eq(outreachMailboxes.id, enrolments.mailboxId))
      .where(eq(enrolmentSteps.id, stepRowId));
    if (whose && !ownsOrManages(by, whose.ownerId)) return { error: TASK_WORDS.notYours };
    const [row] = await tx
      .update(enrolmentSteps)
      .set({ state: "skipped", claimedUntil: null, skipReason: ENGINE_WORDS.skipped, doneBy: by.id, doneVia: by.kind === "agent" ? "tool" : "screen", doneAt: now })
      .where(and(eq(enrolmentSteps.id, stepRowId), inArray(enrolmentSteps.state, ["in_doubt", "due", "open"])))
      .returning({ enrolmentId: enrolmentSteps.enrolmentId, stepId: enrolmentSteps.stepId });
    if (!row) return { error: ENGINE_WORDS.notInDoubt };
    const [e] = await tx
      .select({ id: enrolments.id, stepId: enrolments.stepId, region: enrolments.region, state: enrolments.state, definition: sequenceVersions.definition, zone: sequences.timeZone })
      .from(enrolments)
      .innerJoin(sequenceVersions, eq(sequenceVersions.id, enrolments.versionId))
      .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
      .where(eq(enrolments.id, row.enrolmentId))
      .for("update", { of: enrolments });
    if (e && e.state === "active" && e.stepId === row.stepId) await moveOn(tx, e, e.definition, e.zone, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.step_skipped", targetType: "enrolment_step", targetId: stepRowId });
    return { skipped: true as const };
  });
}
