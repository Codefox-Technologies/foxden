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
 * Record a manually-logged call (from the lead call-logging form) as a row in
 * the `calls` table, so manual calls feed the Manager "Call Activity" report
 * alongside CloudTalk auto-logged ones. `connected` is derived from the outcome
 * (busy / no-answer / wrong-number never connected); talk time is unknown for
 * manual calls, so it stays 0. Moves the lead forward like any call
 * (`moveLeadForCall`), and never a deal stage.
 */
export async function recordManualCall(
  tx: DbOrTx,
  input: {
    contactId: string | null;
    ownerId: string | null;
    /** A key on the call outcome list, offered for the lead's stage (the caller checks). */
    outcome: string;
    activityId?: string | null;
    leadId?: string | null;
    occurredAt?: Date;
    /** The user who logged it, credited with the lead's move; `ownerId` stays the lead's owner for the call report. */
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
 * Correct a logged call after the fact (Bastian): change its outcome and/or
 * notes. Auto-logged CloudTalk calls default the outcome from the connection
 * state, so a rep fixes e.g. call_connected → meeting_booked here. Editing the
 * outcome recomputes `connected` and moves the lead either way (a voicemail
 * corrected to a conversation is a connected call; a pickup corrected to No
 * answer takes back the Contacted move it made, `moveLeadForCall`); editing notes mirrors onto
 * the timeline activity so the contact feed stays in sync. The call log is a
 * shared team record, so any logged-in user may edit any call.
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
    // The outcome the call already has stands even once archived: the Reports form posts it back with every notes edit.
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
  // Only an outcome a person changed is their word on the call. The Reports
  // edit form posts the current outcome with every notes edit, and a talk-time
  // guess posted back unchanged must still wait for the transcript.
  if (set.outcome && set.outcome !== row.outcome) await moveLeadForCall(tx, callId, { byHand: true });

  // Keep the mirrored timeline activity's body in sync with the notes.
  if (row.activityId && notes !== undefined) {
    await tx.update(activities).set({ body: notes }).where(eq(activities.id, row.activityId));
  }
}

/**
 * Delete a logged call and its mirrored timeline activity. Any user may delete
 * any call — the call log is a shared team record (same team decision as edit).
 * Every FK into `calls` is ON DELETE SET NULL and `ai_signals`/`transcript` are
 * columns on the row, so deleting the row (and its mirror) leaves other calls'
 * report counts untouched. Returns true when a row was actually removed.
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

/**
 * Read one call's full detail — the AI fields (our own notes + summary, the
 * structured transcript signals, and the full transcript) that until now only
 * the Call Activity report surfaced. Backs the `get_call` MCP tool so an agent
 * can read a call's transcript + notes, not just the aggregated deal signals.
 * Returns null when no call has that id.
 */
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
      // Which of the person's numbers it reached, as its timeline entry says ("via HQ line").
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

  // Surface the same pipeline status the Reports list shows, so an agent asking
  // over MCP sees whether a call is still transcribing / analyzing / stuck. Look
  // up both the transcribe and the signal-extraction jobs (analysis is settled by
  // `ai_signals`, not `ai_notes`).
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
