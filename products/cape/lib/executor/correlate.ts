import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { commands } from "@/lib/db/schema/executor";
import { adapterBindings } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import { getDriver } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";

/**
 * Every command kind that starts one recording segment on one leg. One set, so the one-candidate rule spans all of
 * them.
 */
export const SEGMENT_KINDS = ["recording.start", "voicemail.answer", "call.redirect"];

export type RecordingCorrelation =
  | { outcome: "bound"; binding: typeof adapterBindings.$inferSelect; command: typeof commands.$inferSelect }
  | { outcome: "none" }
  | { outcome: "ambiguous"; candidates: number };

/**
 * Bound only when the CallSid's leg has exactly one `uncertain` or `unresolved` segment-starting command with an
 * unbound segment. Two or more binds nothing: a guess would attribute one person's audio to another segment. A
 * `submitted` command still has its response coming.
 */
export async function correlateRecordingStart(tx: Tx, account: string, callSid: string | null, recordingSid: string): Promise<RecordingCorrelation> {
  if (!callSid || !getDriver().ids.call(callSid)) return { outcome: "none" };
  const [leg] = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, account),
    eq(adapterBindings.providerId, callSid), eq(adapterBindings.ourKind, "leg")));
  if (!leg) return { outcome: "none" };
  const candidates = await tx.select().from(commands).where(and(inArray(commands.state, ["uncertain", "unresolved"]),
    sql`${commands.desiredEffect}->>'kind' IN (${sql.join(SEGMENT_KINDS.map(k => sql`${k}`), sql`, `)})`, sql`${commands.desiredEffect}->>'legId' = ${leg.ourId}`,
    sql`NOT EXISTS (SELECT 1 FROM adapter_bindings b WHERE b.our_kind = 'recording_segment' AND b.our_id = ${commands.desiredEffect}->>'segmentId')`))
    .orderBy(commands.decisionSeq, commands.decisionOrdinal).for("update");
  if (candidates.length === 0) return { outcome: "none" };
  if (candidates.length > 1) return { outcome: "ambiguous", candidates: candidates.length };
  const [command] = candidates;
  const [binding] = await tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, providerScope: account, providerId: recordingSid,
    ourKind: "recording_segment", ourId: String(command.desiredEffect.segmentId), createdByCommandId: command.id }).onConflictDoNothing().returning();
  // The unique provider index lost a race to another binding of this SID: use
  // it only if it is this segment's, otherwise bind nothing.
  if (!binding) {
    const [existing] = await tx.select().from(adapterBindings).where(and(eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, account),
      eq(adapterBindings.providerId, recordingSid), eq(adapterBindings.ourKind, "recording_segment")));
    return existing?.ourId === String(command.desiredEffect.segmentId) ? { outcome: "bound", binding: existing, command } : { outcome: "ambiguous", candidates: 1 };
  }
  return { outcome: "bound", binding, command };
}
