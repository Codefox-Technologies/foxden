import { eq, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { activities, calls, jobOutbox } from "@/db/schema";
import { features } from "@/config/env";
import { connectedCallSql, isConnectedOutcome } from "@/modules/leads/call-outcomes";
import { callOutcomeRoles, isOfferedOption } from "@/modules/settings/option-lists";
import { moveLeadForCall } from "@/modules/leads/outreach";
import type { CallLine } from "./lines";
import { deriveCallProcessing } from "./status";

/**
 * `connected` is derived from the outcome; talk time is unknown, so it stays 0. Moves the lead forward
 * like any call (`moveLeadForCall`), never a deal stage.
 */
export async function recordManualCall(
  tx: DbOrTx,
  input: {
    contactId: string | null;
    ownerId: string | null;
    /** On the call outcome list, offered for the lead's stage (the caller checks). */
    outcome: string;
    activityId?: string | null;
    leadId?: string | null;
    occurredAt?: Date;
    /** Credited with the lead's move; `ownerId` stays the lead's owner for the call report. */
    loggedBy?: string | null;
  },
): Promise<string> {
  const id = newId("call");
  const startedAt = input.occurredAt ?? new Date();
  await tx.insert(calls).values({
    id,
    provider: "manual",
    providerCallId: `manual:${id}`,
    direction: "outbound",
    connected: isConnectedOutcome(input.outcome, await callOutcomeRoles(tx)),
    outcome: input.outcome,
    outcomeByHand: true,
    contactId: input.contactId,
    ownerId: input.ownerId,
    activityId: input.activityId ?? null,
    startedAt,
    talkTimeSec: 0,
    payload: { source: "manual", leadId: input.leadId ?? null, loggedBy: input.loggedBy ?? null },
  });
  await moveLeadForCall(tx, id);
  return id;
}

/**
 * Any signed-in user may edit any call: the log is the team's. Editing the outcome recomputes `connected`
 * and moves the lead either way (a pickup corrected to No answer takes back the Contacted move it made,
 * `moveLeadForCall`). Editing notes also updates the timeline activity.
 */
export async function updateCall(
  tx: DbOrTx,
  callId: string,
  patch: { outcome?: string; notes?: string | null },
): Promise<void> {
  const [row] = await tx
    .select({ activityId: calls.activityId, outcome: calls.outcome })
    .from(calls)
    .where(eq(calls.id, callId))
    .limit(1);
  if (!row) throw new Error("Call not found");

  const set: Partial<typeof calls.$inferInsert> = { updatedAt: new Date() };
  if (patch.outcome !== undefined && patch.outcome !== "") {
    // The outcome the call already has stands even once archived: the Reports form posts it back with every
    // notes edit.
    if (patch.outcome !== row.outcome && !(await isOfferedOption(tx, "call_outcome", patch.outcome))) {
      throw new Error(`Unknown outcome: ${patch.outcome}`);
    }
    set.outcome = patch.outcome;
    set.connected = isConnectedOutcome(patch.outcome, await callOutcomeRoles(tx));
    // A changed outcome is a person's word, never ingest's guess again (`isConnectedCall`).
    if (patch.outcome !== row.outcome) set.outcomeByHand = true;
  }
  const notes = patch.notes !== undefined ? patch.notes?.trim() || null : undefined;
  if (notes !== undefined) set.aiNotes = notes;

  await tx.update(calls).set(set).where(eq(calls.id, callId));
  // Only an outcome a person changed is their word. The edit form posts the current outcome with every notes
  // edit, and a talk-time guess posted back unchanged must still wait for the transcript.
  if (set.outcome && set.outcome !== row.outcome) await moveLeadForCall(tx, callId, { byHand: true });

  // Keep the timeline activity's body in step with the notes.
  if (row.activityId && notes !== undefined) {
    await tx.update(activities).set({ body: notes }).where(eq(activities.id, row.activityId));
  }
}

/**
 * Any user may delete any call. Its timeline activity goes too; every FK into `calls` is ON DELETE SET
 * NULL. True when a row was removed.
 */
export async function deleteCall(tx: DbOrTx, callId: string): Promise<boolean> {
  const [row] = await tx
    .delete(calls)
    .where(eq(calls.id, callId))
    .returning({ activityId: calls.activityId });
  if (!row) return false;
  if (row.activityId) {
    await tx.delete(activities).where(eq(activities.id, row.activityId));
  }
  return true;
}

/** Null when no call has that id. */
export async function getCall(db: DbOrTx, callId: string) {
  const [row] = await db
    .select({
      id: calls.id,
      direction: calls.direction,
      outcome: calls.outcome,
      // A conversation, as every report counts one; `pickedUp` (any talk at all) decides transcription.
      connected: sql<boolean>`${sql.raw(connectedCallSql('"calls"'))}`,
      pickedUp: calls.connected,
      talkTimeSec: calls.talkTimeSec,
      startedAt: calls.startedAt,
      endedAt: calls.endedAt,
      provider: calls.provider,
      contactId: calls.contactId,
      // As its timeline entry says ("via HQ line").
      via: sql<CallLine | null>`(SELECT a.payload->>'via' FROM activities a WHERE a.id = ${calls.activityId})`,
      ownerId: calls.ownerId,
      aiSummary: calls.aiSummary,
      aiNotes: calls.aiNotes,
      aiSignals: calls.aiSignals,
      transcript: calls.transcript,
      recordingUrl: calls.recordingUrl,
    })
    .from(calls)
    .where(eq(calls.id, callId))
    .limit(1);
  if (!row) return null;

  // The same pipeline status the Reports list shows. Analysis is settled by `ai_signals`, not `ai_notes`.
  const jobCols = {
    status: jobOutbox.status,
    attempts: jobOutbox.attempts,
    maxAttempts: jobOutbox.maxAttempts,
    runAt: jobOutbox.runAt,
    createdAt: jobOutbox.createdAt,
  } as const;
  const [transcribeJob, signalsJob] = await Promise.all([
    db.select(jobCols).from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `call-transcribe:${callId}`)).limit(1),
    db.select(jobCols).from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `call-signals:${callId}`)).limit(1),
  ]);
  const snap = (j: (typeof transcribeJob)[number] | undefined) =>
    j
      ? {
          status: j.status,
          attempts: j.attempts,
          maxAttempts: j.maxAttempts,
          runAt: j.runAt ? j.runAt.getTime() : null,
          createdAt: j.createdAt ? j.createdAt.getTime() : null,
        }
      : null;
  const { pickedUp, provider: _provider, endedAt: _endedAt, ...call } = row;
  const processing = deriveCallProcessing({
    connected: pickedUp,
    hasRecording: row.recordingUrl != null,
    hasTranscript: row.transcript != null,
    hasSignals: row.aiSignals != null,
    signalExtractionOn: features.callSignalExtraction(),
    talkTimeSec: row.talkTimeSec,
    now: Date.now(),
    transcribedBySender: row.provider === "cape",
    endedAt: row.endedAt ? row.endedAt.getTime() : null,
    transcribeJob: snap(transcribeJob[0]),
    signalsJob: snap(signalsJob[0]),
  });
  return { ...call, processing };
}
