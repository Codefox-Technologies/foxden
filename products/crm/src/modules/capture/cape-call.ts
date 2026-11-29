import { and, eq, sql as dsql } from "drizzle-orm";
import {
  callAnalyzedSchema,
  callCompletedSchema,
  callDeletedSchema,
  type CallAnalyzed,
  type CallCompleted,
  type CallDeleted,
} from "@codefox/shared/contracts/events.ts";
import { idempotencyKey } from "@codefox/shared/contracts/hmac.ts";
import type { DbOrTx } from "@/db/client";
import { activities, calls as callsTable, contacts, webhookDeliveries } from "@/db/schema";
import { enqueueCallSignalExtraction } from "@/modules/calls/signals";
import type { CallOutcome } from "@/modules/leads/call-outcomes";
import { moveLeadForCall } from "@/modules/leads/outreach";
import { processCloudtalkCall } from "./service";

/**
 * Cape Calls → Fennec (stage 9, plan 06 P2): every Cape call lands here the way a CloudTalk call does — a `calls`
 * row under `provider = 'cape'`, the timeline activity, the call-back task for a missed call — through the same
 * ingest (`processCloudtalkCall`), with Cape's own facts passed in rather than inferred.
 *
 * The contract is packages/shared's, imported, never restated here: no local schema.
 *
 * Three things differ from CloudTalk, all deliberate:
 *  - **Fennec never transcribes a Cape call.** Cape transcribes and summarises its own calls and sends the text as
 *    `call.analyzed`; the ingest skips the audio path for any provider but CloudTalk.
 *  - **Fennec holds no audio.** `recording_url` is a Fennec route that fetches from Cape — under Cape's rules, signed,
 *    and logged there — only when someone presses play (`app/api/calls/cape/[interactionId]/recording`).
 *  - **The outcome is Cape's.** The wrap-up's category maps to Fennec's vocabulary below; the full disposition stays
 *    in `payload`.
 */

type CapeEvent = CallCompleted | CallAnalyzed | CallDeleted;

const CAPE_TYPES = ["call.completed", "call.analyzed", "call.deleted"] as const;

/** One of the three shared schemas, chosen by `type`. Anything else is refused. */
export function parseCapeEvent(payload: unknown): CapeEvent {
  const type = (payload as { type?: unknown } | null)?.type;
  if (type === "call.completed") return callCompletedSchema.parse(payload);
  if (type === "call.analyzed") return callAnalyzedSchema.parse(payload);
  if (type === "call.deleted") return callDeletedSchema.parse(payload);
  throw new Error("cape_unknown_event");
}

/** `cape:<type>:<id>`, recomputed from the signed body — null (a 400) for an unknown type or a missing id. */
export function capeIdempotencyKey(payload: Record<string, unknown>): string | null {
  const { type, id } = payload;
  if (typeof type !== "string" || !(CAPE_TYPES as readonly string[]).includes(type)) return null;
  if (typeof id !== "string" || !id) return null;
  return idempotencyKey({ source: "cape", type, id });
}

/** Where Fennec's player asks for a Cape call's audio. Keyed on the interaction, which is the row's provider id. */
export function capeRecordingPath(interactionId: string): string {
  return `/api/calls/cape/${encodeURIComponent(interactionId)}/recording`;
}

const CATEGORY_OUTCOME: Record<string, CallOutcome | null> = {
  connected: "call_connected",
  voicemail: "no_answer",
  no_answer: "no_answer",
  busy: "busy",
  wrong_number: "wrong_number",
  do_not_contact: "do_not_contact",
  // A sales verdict Fennec's call enum has no member for: the talk-time default answers "did anyone speak".
  positive: null,
  negative: null,
  callback: null,
};

/** Cape's call as one of Fennec's call outcomes (plan 06 P2's mapping). */
export function capeOutcome(event: CallCompleted): CallOutcome {
  const byTalk: CallOutcome = event.talkSec > 0 ? "call_connected" : "no_answer";
  if (event.disposition) return CATEGORY_OUTCOME[event.disposition.category] ?? byTalk;
  if (event.result === "answered") return byTalk;
  if (event.result === "busy") return "busy";
  return "no_answer";
}

/** Why a Cape delivery was passed over: Cape deleted the call's personal data, so there is nothing left to take. */
const CAPE_ERASED = "cape_call_deleted";

/** Marks a stored delivery, and a call row, whose call Cape deleted (`processCapeDeleted`). */
function erased(payload: unknown): boolean {
  return typeof (payload as { erasedAt?: unknown } | null)?.erasedAt === "string";
}

/** `{ skipped }` when the delivery is one Cape's deletion already emptied — an operator reads why on the delivery. */
export async function processCapeEvent(tx: DbOrTx, payload: unknown): Promise<{ skipped?: string }> {
  if (erased(payload)) return { skipped: CAPE_ERASED };
  const event = parseCapeEvent(payload);
  if (event.type === "call.completed") await processCapeCall(tx, event);
  else if (event.type === "call.analyzed") return processCapeAnalyzed(tx, event);
  else await processCapeDeleted(tx, event);
  return {};
}

export async function processCapeCall(tx: DbOrTx, event: CallCompleted): Promise<{ contactId: string | null }> {
  const outcome = capeOutcome(event);
  const result = await processCloudtalkCall(
    tx,
    {
      callId: event.id,
      // A missed call and a voicemail are somebody ringing us; the event says which.
      event: event.result === "missed" ? "missed" : event.result === "voicemail" ? "voicemail" : "call",
      direction: event.direction,
      externalNumber: event.externalNumber,
      agentEmail: event.agentEmail,
      startedAt: event.startedAt,
      endedAt: event.endedAt,
      talkTimeSec: event.talkSec,
      campaign: event.campaign?.name ?? null,
      note: event.note,
      recordingUrl: event.recording ? capeRecordingPath(event.id) : null,
    },
    {
      provider: "cape",
      contactId: event.fennecContactId,
      outcome,
      endedAt: new Date(event.endedAt),
      payload: event as unknown as Record<string, unknown>,
    },
  );
  // D24: the person asked not to be called — the contact says so in Fennec too, so no dialler here rings them.
  if (outcome === "do_not_contact" && result.contactId) {
    await tx.update(contacts).set({ doNotCall: true, updatedAt: new Date() }).where(eq(contacts.id, result.contactId));
  }
  return { contactId: result.contactId };
}

/** The agent's wrap-up note the call arrived with (`call.completed`'s `note`), or null. */
function agentNote(row: { payload: unknown }): string | null {
  const note = (row.payload as { note?: unknown } | null)?.note;
  return typeof note === "string" && note.trim() ? note : null;
}

async function capeRow(tx: DbOrTx, interactionId: string) {
  const [row] = await tx
    .select()
    .from(callsTable)
    .where(and(eq(callsTable.provider, "cape"), eq(callsTable.providerCallId, interactionId)))
    .limit(1);
  return row ?? null;
}

/**
 * The transcript and summary, onto the row `call.completed` wrote. Cape sends this only after that delivery was
 * taken, so a missing row is a race, not a stray: throw, the delivery fails, and Cape sends it again.
 * A later revision replaces the text. Signals are extracted as for a CloudTalk transcript; nothing is transcribed.
 */
export async function processCapeAnalyzed(tx: DbOrTx, event: CallAnalyzed): Promise<{ skipped?: string }> {
  const row = await capeRow(tx, event.callId);
  if (!row) throw new Error(`cape_call_not_found: ${event.callId}`);
  // Review F6 M-1: an analysis that was in flight when Cape deleted the call (a retry racing the deletion) must not
  // bring the text back — and the copy of it this delivery just stored goes the way the others went.
  if (erased(row.payload)) {
    await eraseCapeDeliveries(tx, event.callId);
    return { skipped: CAPE_ERASED };
  }
  const aiSummary = event.summary?.tldr.trim() ? event.summary.tldr : null;
  const aiNotes = event.summary?.actionItems.length ? event.summary.actionItems.join("\n") : null;
  await tx
    .update(callsTable)
    .set({ transcript: event.transcript, aiSummary, aiNotes, updatedAt: new Date() })
    .where(eq(callsTable.id, row.id));
  if (row.activityId) {
    // Stage 9 P5 (a real call): the agent's own wrap-up note stays first — she typed it on purpose, and it is
    // what Fennec keeps when Cape's retention takes the AI's words away (`processCapeDeleted`). The AI's words follow it.
    await tx
      .update(activities)
      .set({
        body: [agentNote(row), aiSummary ? `AI summary: ${aiSummary}` : null, aiNotes ? `Follow-up: ${aiNotes}` : null]
          .filter((part): part is string => !!part).join("\n\n") || null,
        outcomeSummary: aiSummary?.slice(0, 500) ?? null,
      })
      .where(eq(activities.id, row.activityId));
  }
  await enqueueCallSignalExtraction(tx, { callId: row.id, transcript: event.transcript, connected: row.connected });
  // The transcript makes a connected call final (`isConnectionFinal`), so the lead moves now rather than at the
  // settling job an hour after the call — as a CloudTalk transcript landing does.
  if (row.contactId) await moveLeadForCall(tx, row.id);
  return {};
}

/**
 * Cape deleted the call's recording and personal data (its retention, or an erasure), so Fennec's copy goes too
 * (D28): the recording link, the transcript, the AI fields and the signals read from them. The row and its outcome
 * stay — that a call happened, and how it ended, are Fennec's sales record.
 *
 * Review F6 I-1: so do the raw copies. Every delivery Fennec stored for the call — `call.completed` with the note and
 * the number, each `call.analyzed` with the transcript and summary — is cut down to its envelope
 * (`eraseCapeDeliveries`), whether or not the row exists (a completed that never processed still holds its text). The
 * row is marked `erasedAt`, so an analysis that arrives after this is passed over rather than written back (M-1).
 */
async function processCapeDeleted(tx: DbOrTx, event: CallDeleted): Promise<void> {
  await eraseCapeDeliveries(tx, event.id);
  const row = await capeRow(tx, event.id);
  if (!row) return;
  await tx
    .update(callsTable)
    .set({
      recordingUrl: null,
      transcript: null,
      aiSummary: null,
      aiNotes: null,
      aiSignals: null,
      payload: dsql`coalesce(${callsTable.payload}, '{}'::jsonb)
        || jsonb_build_object('recording', null, 'erasedAt', ${new Date().toISOString()}::text)`,
      updatedAt: new Date(),
    })
    .where(eq(callsTable.id, row.id));
  if (row.activityId) {
    await tx
      .update(activities)
      .set({
        // The AI's words go with the transcript; the agent's note is Fennec's record of the call and stays.
        body: agentNote(row),
        outcomeSummary: null,
        payload: dsql`jsonb_set(coalesce(${activities.payload}, '{}'::jsonb), '{recordingUrl}', 'null'::jsonb)`,
      })
      .where(eq(activities.id, row.activityId));
  }
}

/**
 * What a stored Cape delivery keeps once Cape deleted its call: the envelope and the ids, plus when it was emptied.
 * The row itself stays — its `(source, idempotency_key)` is what makes a replay of what Cape sent before a no-op —
 * and so does its status. Nothing of the call's content survives: no transcript, summary, note, number, agent or
 * file reference. A `call.deleted` delivery carries none of those and is left as it is.
 */
async function eraseCapeDeliveries(tx: DbOrTx, interactionId: string): Promise<void> {
  const p = webhookDeliveries.payload;
  await tx
    .update(webhookDeliveries)
    .set({
      payload: dsql`jsonb_strip_nulls(jsonb_build_object('v', ${p}->'v', 'source', ${p}->'source', 'type', ${p}->'type',
        'id', ${p}->'id', 'callId', ${p}->'callId', 'orgId', ${p}->'orgId', 'emittedAt', ${p}->'emittedAt',
        'erasedAt', ${new Date().toISOString()}::text))`,
    })
    .where(
      and(
        eq(webhookDeliveries.source, "cape"),
        dsql`${p}->>'type' IN ('call.completed', 'call.analyzed')`,
        dsql`(${p}->>'id' = ${interactionId} OR ${p}->>'callId' = ${interactionId})`,
        dsql`NOT (${p} ? 'erasedAt')`,
      ),
    );
}
