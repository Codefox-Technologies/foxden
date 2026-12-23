import { and, asc, count, eq, sql } from "drizzle-orm";
import { features } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { contacts, sequenceEnrollments, sequenceSteps, sequences, sequencesEnded } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { handOverUnasked, handedToGrowth } from "@/modules/integrations/growth/sequences";

/**
 * Fennec no longer sends follow-up sequences, and this never writes to anybody. It runs when the worker
 * starts and for each `sequence.tick` an older build left in the outbox, because an older build may still
 * enrol people while the two run side by side. A second run finds nobody active and changes nothing.
 */

export const SEQUENCES_ENDED_REASON = "fennec_sequences_ended";

/** Each person gets a line on their record. Null when nobody was active. */
export async function endSequences(db: Db, now: Date = new Date()): Promise<{ ended: number; handed: number } | null> {
  const [someone] = await db.select({ id: sequenceEnrollments.id }).from(sequenceEnrollments).where(eq(sequenceEnrollments.status, "active")).limit(1);
  if (!someone) return null;
  return db.transaction(async (tx) => {
    // Two workers starting together end each person once.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth_sequence_handover'))`);
    let handed = 0;
    // Linked and not handed over yet: the people are kept for the hand-over instead, and wait there for a person's Start.
    if (features.growthLink() && !(await handedToGrowth(tx))) handed = await handOverUnasked(tx, now);
    const stopped = await tx
      .update(sequenceEnrollments)
      .set({ status: "stopped", stopReason: SEQUENCES_ENDED_REASON, nextRunAt: null })
      .where(eq(sequenceEnrollments.status, "active"))
      .returning({ sequenceId: sequenceEnrollments.sequenceId, contactId: sequenceEnrollments.contactId, currentStep: sequenceEnrollments.currentStep });
    if (!stopped.length && !handed) return null;
    const names = new Map((await tx.select({ id: sequences.id, name: sequences.name }).from(sequences)).map((s) => [s.id, s.name]));
    const steps = new Map(
      (await tx.select({ sequenceId: sequenceSteps.sequenceId, n: count() }).from(sequenceSteps).groupBy(sequenceSteps.sequenceId)).map((s) => [s.sequenceId, s.n]),
    );
    for (const e of stopped) {
      const of = steps.get(e.sequenceId) ?? 0;
      // On the person, not their deal: a notice is not work on the deal, and must not make it read as freshly touched.
      await recordActivity(tx, {
        kind: "system",
        subjectType: "contact",
        subjectId: e.contactId,
        title: `Sequence ended: ${names.get(e.sequenceId) ?? "a sequence"}`,
        body: `Fennec no longer sends sequences, so no more of its emails go to them. ${Math.min(e.currentStep, of)} of ${of} had been sent.`,
        occurredAt: now,
      });
    }
    // A later run (someone an older build enrolled since) adds to the one row and shows the notice again.
    await tx
      .insert(sequencesEnded)
      .values({ endedAt: now, ended: stopped.length, handed })
      .onConflictDoUpdate({
        target: sequencesEnded.id,
        set: { ended: sql`${sequencesEnded.ended} + ${stopped.length}`, handed: sql`${sequencesEnded.handed} + ${handed}`, readAt: null, readBy: null },
      });
    await writeAudit(tx, { action: "sequence.ended_all", entityType: "sequence", entityId: "all", after: { ended: stopped.length, handed } });
    return { ended: stopped.length, handed };
  });
}

export interface SequencesNotice {
  endedAt: Date;
  ended: number;
  handed: number;
}

/** What a manager has not read yet about the sequences that stopped, or null. */
export async function sequencesNotice(db: DbOrTx): Promise<SequencesNotice | null> {
  const [row] = await db.select().from(sequencesEnded).limit(1);
  if (!row || row.readAt) return null;
  return { endedAt: row.endedAt, ended: row.ended, handed: row.handed };
}

/** The notice leaves every manager's screen. The lines on people's records stay. */
export async function markSequencesNoticeRead(db: DbOrTx, userId: string, now: Date = new Date()): Promise<void> {
  await db.update(sequencesEnded).set({ readAt: now, readBy: userId }).where(sql`${sequencesEnded.readAt} IS NULL`);
}

export async function peopleEnded(db: DbOrTx, limit = 200): Promise<Array<{ contactId: string; name: string; sequence: string; sent: number }>> {
  const rows = await db
    .select({ contactId: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, sequence: sequences.name, sent: sequenceEnrollments.currentStep })
    .from(sequenceEnrollments)
    .innerJoin(contacts, eq(contacts.id, sequenceEnrollments.contactId))
    .innerJoin(sequences, eq(sequences.id, sequenceEnrollments.sequenceId))
    .where(and(eq(sequenceEnrollments.status, "stopped"), eq(sequenceEnrollments.stopReason, SEQUENCES_ENDED_REASON)))
    .orderBy(asc(sequences.name), asc(contacts.lastName), asc(contacts.firstName))
    .limit(limit);
  return rows.map((r) => ({ contactId: r.contactId, name: [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email || "No name", sequence: r.sequence, sent: r.sent }));
}
