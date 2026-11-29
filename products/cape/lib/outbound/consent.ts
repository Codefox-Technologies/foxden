import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db } from "@/lib/db/client";
import { consentRecords } from "@/lib/db/schema/outbound";
import { newId } from "@/lib/ids";
import { logAccess } from "@/lib/admin/access-log";
import { displayCallerNumber } from "@/lib/calls/display";

/**
 * "Consent given on this call" (plan 03 P3; `01` §6.2, POPIA s69: the burden of proof is the marketer's, so the
 * answer must be on the recording). The agent on a call records what the other party said about sales calls — yes or
 * no — and the ledger keeps the call, its recording and how far into it (`offset_ms`, from the recording's own
 * `recording.capturing`, the anchor Call detail plays from), with the agent and the time. Append-only (0034).
 *
 * Stage 3c review C1 — it is evidence only if it can be heard. The write is refused unless:
 *  - this user had an agent leg on the call whose join was confirmed (`not_found` otherwise: no probing);
 *  - the call was answered (an outbound call's customer answered, with her in the room) — `not_answered`;
 *  - the call is being recorded: a `recording.capturing` for it exists — `no_recording`;
 *  - the call is live with her leg still on it, or it ended within the last 2 minutes (the hang-up race) —
 *    `call_over`;
 *  - the number was presented — `no_number`.
 * The offset is measured to now or to the call's end, whichever is first, so it always falls inside the call; 0035
 * makes the database refuse consent without a recording, or on another call's recording.
 *
 * **"Said no" is sticky on its call**: once a "no" is recorded on a call, an "Agreed" on that same call is refused
 * (`said_no`). Only a later answered, recorded call can bring new consent; the admission reads the latest valid record,
 * and a call holding any "no" counts as "no" (`lib/engine/outbound.ts` `salesFacts`).
 *
 * Written in the web process, like the admin ledgers: it is evidence for the NEXT call's admission, not an effect on
 * this one.
 */
export const consentPost = z.object({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), outcome: z.enum(["given", "refused"]) }).strict();
/** Calls that ended this long ago still take an answer pressed as they hung up. */
export const CONSENT_GRACE_SECONDS = 120;

export type ConsentRecordView = { id: string; number: string; outcome: "given" | "refused"; recordingId: string | null; offsetMs: number | null; recordedAt: string };
export type ConsentResult = { status: "ok"; record: ConsentRecordView }
  | { status: "not_found" } | { status: "no_number" } | { status: "not_answered" } | { status: "no_recording" } | { status: "not_recorded" } | { status: "call_over" } | { status: "said_no" };

type CallRow = { tenant_id: string; client_id: string; e164: string | null; number_class: string | null; live_mine: boolean; recent: boolean; answered: boolean;
  recording_id: string | null; offset_ms: number | null; at: Date };

/** The call as the consent keys need it: hers (or nothing), its number, answered, recording, and still within reach. */
async function callFor(q: Pick<typeof db, "execute">, userId: string, interactionId: string): Promise<CallRow | undefined> {
  const [call] = await q.execute<CallRow>(sql`
    SELECT i.tenant_id, i.client_id, cn.e164, cn.number_class,
      (i.state = 'live' AND EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
        WHERE l.interaction_id = i.id AND l.role = 'agent' AND s.user_id = ${userId} AND l.state <> 'ended')) AS live_mine,
      (i.state = 'closed' AND i.closed_at > clock_timestamp() - ${CONSENT_GRACE_SECONDS} * interval '1 second') AS recent,
      (i.direction = 'inbound' OR EXISTS (SELECT 1 FROM outbound_attempts a WHERE a.interaction_id = i.id AND a.answered_at IS NOT NULL
        AND a.result_detail IS DISTINCT FROM 'answered-without-agent')) AS answered,
      cap.recording_id,
      CASE WHEN cap.at IS NULL THEN NULL
        ELSE GREATEST(0, floor(extract(epoch FROM LEAST(clock_timestamp(), COALESCE(i.closed_at, clock_timestamp())) - cap.at) * 1000))::int END AS offset_ms,
      clock_timestamp() AS at
    FROM interactions i LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
    LEFT JOIN LATERAL (SELECT e.payload->>'recordingId' AS recording_id, COALESCE(e.occurred_at, e.recorded_at) AS at FROM call_events e
      WHERE e.interaction_id = i.id AND e.type = 'recording.capturing' ORDER BY e.log_position DESC LIMIT 1) cap ON TRUE
    WHERE i.id = ${interactionId} AND EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
      JOIN observations o ON o.leg_id = l.id AND o.type = 'member.joined' AND o.applied_at IS NOT NULL
      WHERE l.interaction_id = i.id AND l.role = 'agent' AND s.user_id = ${userId})`);
  return call;
}

export async function recordConsentOnCall(actor: { userId: string; req: Request }, input: z.infer<typeof consentPost>): Promise<ConsentResult> {
  return db.transaction(async tx => {
    // One answer at a time per call, so a "no" and an "Agreed" pressed together cannot both look first.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`consent:${input.interactionId}`}))`);
    const call = await callFor(tx, actor.userId, input.interactionId);
    if (!call) return { status: "not_found" } as const;
    if (!call.e164 || call.number_class !== "presented") return { status: "no_number" } as const;
    if (!call.live_mine && !call.recent) return { status: "call_over" } as const;
    if (!call.answered) return { status: "not_answered" } as const;
    if (!call.recording_id || call.offset_ms === null) {
      // A call the engine decided not to record (policy, the number's switch, an unproven profile, no notice) will never
      // have a recording: "it hasn't started yet — try again" said otherwise, for ever.
      const [skipped] = await tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${input.interactionId} AND type = 'recording.not_planned' LIMIT 1`);
      return skipped ? { status: "not_recorded" } as const : { status: "no_recording" } as const;
    }
    if (input.outcome === "given") {
      const [no] = await tx.execute(sql`SELECT 1 FROM consent_records WHERE interaction_id = ${input.interactionId} AND kind = 'consent' AND outcome = 'refused' LIMIT 1`);
      if (no) return { status: "said_no" } as const;
    }
    const id = newId("cns");
    await tx.insert(consentRecords).values({ id, tenantId: call.tenant_id, clientId: call.client_id, e164: call.e164, kind: "consent", outcome: input.outcome,
      source: "on-call", interactionId: input.interactionId, recordingId: call.recording_id, offsetMs: call.offset_ms,
      recordedBy: actor.userId, recordedAt: new Date(call.at) });
    await logAccess(tx, { userId: actor.userId, action: "call.consent", subject: `call:${input.interactionId}`, req: actor.req,
      detail: { consentId: id, outcome: input.outcome, recordingId: call.recording_id, offsetMs: call.offset_ms } });
    return { status: "ok", record: { id, number: displayCallerNumber(call.e164), outcome: input.outcome, recordingId: call.recording_id,
      offsetMs: call.offset_ms, recordedAt: new Date(call.at).toISOString() } } as const;
  });
}

/**
 * Review M8: what was recorded on this call, for the keys after a reload — the latest record, and whether the call
 * holds a "no" (then "Agreed" is no longer offered). Only for an agent who was on the call; null otherwise.
 */
export async function consentOnCall(userId: string, interactionId: string): Promise<{ record: ConsentRecordView | null; saidNo: boolean } | null> {
  if (!(await callFor(db, userId, interactionId))) return null;
  const rows = await db.execute<{ id: string; e164: string; outcome: "given" | "refused"; recording_id: string | null; offset_ms: number | null; recorded_at: Date }>(sql`
    SELECT id, e164, outcome, recording_id, offset_ms, recorded_at FROM consent_records WHERE interaction_id = ${interactionId} AND kind = 'consent'
    ORDER BY recorded_at DESC, id DESC`);
  const last = rows[0];
  return { saidNo: rows.some(r => r.outcome === "refused"),
    record: last ? { id: last.id, number: displayCallerNumber(last.e164), outcome: last.outcome, recordingId: last.recording_id, offsetMs: last.offset_ms,
      recordedAt: new Date(last.recorded_at).toISOString() } : null };
}
