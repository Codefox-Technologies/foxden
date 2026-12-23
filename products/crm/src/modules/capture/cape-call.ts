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
import { activities, calls as callsTable, webhookDeliveries } from "@/db/schema";
import { refuseForClient } from "@/modules/calls/blocked-numbers";
import { enqueueCallSignalExtraction } from "@/modules/calls/signals";
import { markDoNotCall } from "@/modules/integrations/cape/do-not-call";
import type { CallOutcome } from "@/modules/leads/call-outcomes";
import { moveLeadForCall } from "@/modules/leads/outreach";
import { processCloudtalkCall } from "./service";

/**
 * A Cape call goes through the same ingest as a CloudTalk one (`processCloudtalkCall`), with three
 * differences: Fennec never transcribes it (Cape sends the text as `call.analyzed`), Fennec holds no audio
 * (`recording_url` is a Fennec route that fetches from Cape on play), and the outcome is Cape's, mapped
 * below, with the full disposition kept in `payload`.
 */

type CapeEvent = CallCompleted | CallAnalyzed | CallDeleted;

const CAPE_TYPES = ["call.completed", "call.analyzed", "call.deleted"] as const;

/** Chosen by `type`. Anything else is refused. */
export function parseCapeEvent(payload: unknown): CapeEvent {
  const type = (payload as { type?: unknown } | null)?.type;
  if (type === "call.completed") return callCompletedSchema.parse(payload);
  if (type === "call.analyzed") return callAnalyzedSchema.parse(payload);
  if (type === "call.deleted") return callDeletedSchema.parse(payload);
  throw new Error("cape_unknown_event");
}

/** `cape:<type>:<id>`, from the signed body. Null (a 400) for an unknown type or a missing id. */
export function capeIdempotencyKey(payload: Record<string, unknown>): string | null {
  const { type, id } = payload;
  if (typeof type !== "string" || !(CAPE_TYPES as readonly string[]).includes(type)) return null;
  if (typeof id !== "string" || !id) return null;
  return idempotencyKey({ source: "cape", type, id });
}

/** Keyed on the interaction, which is the row's provider id. */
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
  // Fennec's call outcomes have no member for this: the talk-time default answers "did anyone speak".
  positive: null,
  negative: null,
  callback: null,
};

export function capeOutcome(event: CallCompleted): CallOutcome {
  const byTalk: CallOutcome = event.talkSec > 0 ? "call_connected" : "no_answer";
  if (event.disposition) return CATEGORY_OUTCOME[event.disposition.category] ?? byTalk;
  if (event.result === "answered") return byTalk;
  if (event.result === "busy") return "busy";
  return "no_answer";
}

/** Cape deleted the call's personal data, so there is nothing left to take. */
const CAPE_ERASED = "cape_call_deleted";

function erased(payload: unknown): boolean {
  return typeof (payload as { erasedAt?: unknown } | null)?.erasedAt === "string";
}

/** `{ skipped }` when Cape's deletion already emptied the delivery. */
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
      // A missed call and a voicemail are both somebody ringing us; the event says which.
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
  // The person asked not to be called, so Fennec holds it against the person as well as the number (which
  // Cape sends to its own door). One said to a single client of Cape's is that client's only; when Cape does
  // not say, or has a single client, it is everybody's.
  if (outcome === "do_not_contact" && result.contactId) {
    const why = { by: "cape", source: "objection", reason: null, callId: event.id };
    if (event.refusedClient) await refuseForClient(tx, { refusalId: `call:${event.id}`, client: event.refusedClient, about: { contactId: result.contactId }, why });
    else await markDoNotCall(tx, result.contactId, why);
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
 * Cape sends this only after `call.completed` was taken, so a missing row is a race: throw, and Cape sends
 * it again. A later revision replaces the text. Nothing is transcribed.
 */
export async function processCapeAnalyzed(tx: DbOrTx, event: CallAnalyzed): Promise<{ skipped?: string }> {
  const row = await capeRow(tx, event.callId);
  if (!row) throw new Error(`cape_call_not_found: ${event.callId}`);
  // An analysis in flight when Cape deleted the call must not bring the text back, and the copy this
  // delivery just stored is emptied too.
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
    // The agent's own note stays first: Fennec keeps it when Cape's retention takes the AI's words away
    // (`processCapeDeleted`).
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
  // The transcript makes a connected call final (`isConnectionFinal`), so the lead moves now rather than an
  // hour after the call.
  if (row.contactId) await moveLeadForCall(tx, row.id);
  return {};
}

/**
 * Cape deleted the call's recording and personal data, so Fennec's copy goes too: the link, the
 * transcript, the AI fields and signals, and every stored delivery's content, whether or not the row
 * exists. The row and its outcome stay. It is marked `erasedAt`, so an analysis that arrives later is
 * passed over rather than written back.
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
 * Keeps the envelope, the ids, when it was emptied and the status. The row stays, because its `(source,
 * idempotency_key)` makes a replay a no-op. No transcript, summary, note, number, agent or file reference
 * may survive.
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
