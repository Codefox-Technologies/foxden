import { and, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { commands } from "@/lib/db/schema/executor";
import { adapterBindings } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import { getDriver } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";

/** Every command kind that starts one recording segment on one leg: the E4
 * REST start, and slice 1's voicemail answer and redirect (whose `<Record>`
 * produces the segment). One set, so the one-candidate rule spans all three. */
export const SEGMENT_KINDS = ["recording.start", "voicemail.answer", "call.redirect"];

export type RecordingCorrelation =
  | { outcome: "bound"; binding: typeof adapterBindings.$inferSelect; command: typeof commands.$inferSelect }
  | { outcome: "none" }
  | { outcome: "ambiguous"; candidates: number };

/**
 * EX-17: a provider recording SID we hold no binding for, tied back to the one
 * `recording.start` that can have produced it.
 *
 * The SID is normally bound from the start command's REST response. When that
 * response is lost the command is `uncertain` and the provider's recording is
 * running with no owner. The only identity the provider gives us that we
 * already hold is the CallSid, bound to our leg — so the SID is bound when the
 * CallSid's leg has **exactly one** `uncertain` segment-starting command (a
 * `recording.start`, or a voicemail answer/redirect — `SEGMENT_KINDS`) whose segment
 * is still unbound. Zero candidates is `none`; two or more is `ambiguous` and
 * binds nothing: a guess would attribute one person's audio to another
 * segment's plan.
 *
 * Only `uncertain` commands — and `unresolved` ones, whose open record a late
 * callback may close (ES-16) — are candidates. A `submitted` one still has its
 * response coming, and that response is the binding; the caller waits out that
 * race as it always has.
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
