import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { newId } from "@/lib/ids";

/**
 * Bastian, (0096): a call an assistant asks the agent's own console to place. The server never dials on its
 * own — the audio is the console's — so a request waits here until her open console takes it on its offers poll and
 * dials it through `POST /api/agent/dial`, which settles it: the call it made, or why it was refused. Nobody took it in
 * `CALL_REQUEST_TTL_SECONDS`: expired.
 */
export const CALL_REQUEST_TTL_SECONDS = 60;

export type CallRequestPurpose = "reply" | "service" | "sales";
export type CallRequestState = "pending" | "dialling" | "refused" | "expired";
/** What the console needs to dial it. */
export type PendingCallRequest = { id: string; to: string; purpose: CallRequestPurpose; fromNumberId: string | null; fennecContactId: string | null };
/** What the assistant reads back: the request, and once dialled, where the call is. */
export type CallRequestView = {
  requestId: string; state: CallRequestState; to: string; reason: string | null; interactionId: string | null;
  call: { state: "calling" | "ringing" | "connected" | "ended"; result: string | null; answeredAt: string | null; endedAt: string | null } | null;
  createdAt: string; expiresAt: string;
};

/** Settles her pending requests that nobody took in time. */
async function expireStale(userId: string) {
  await db.execute(sql`UPDATE call_requests SET state = 'expired', settled_at = clock_timestamp()
    WHERE user_id = ${userId} AND state = 'pending' AND expires_at <= clock_timestamp()`);
}

/** A new request for her console session, or `request_pending` while one of hers still waits (one at a time). */
export async function createCallRequest(args: { tenantId: string; userId: string; agentSessionId: string; to: string; purpose: CallRequestPurpose;
  fromNumberId: string | null; fennecContactId: string | null; requestedBy: string }): Promise<{ id: string } | { refused: "request_pending"; id: string }> {
  await expireStale(args.userId);
  const id = newId("clr");
  // One pending request per person (0096's unique index), so two at once cannot both wait.
  const [made] = await db.execute<{ id: string }>(sql`
    INSERT INTO call_requests (id, tenant_id, user_id, agent_session_id, to_number, purpose, from_number_id, fennec_contact_id, requested_by, expires_at)
    VALUES (${id}, ${args.tenantId}, ${args.userId}, ${args.agentSessionId}, ${args.to}, ${args.purpose}, ${args.fromNumberId}, ${args.fennecContactId},
      ${args.requestedBy.slice(0, 200)}, clock_timestamp() + make_interval(secs => ${CALL_REQUEST_TTL_SECONDS}))
    ON CONFLICT (user_id) WHERE state = 'pending' DO NOTHING RETURNING id`);
  if (made) return { id: made.id };
  const [waiting] = await db.execute<{ id: string }>(sql`SELECT id FROM call_requests WHERE user_id = ${args.userId} AND state = 'pending'`);
  return { refused: "request_pending", id: waiting?.id ?? "" };
}

/** The oldest request still waiting for this console session, for its offers poll. */
export async function pendingCallRequest(userId: string, agentSessionId: string): Promise<PendingCallRequest | null> {
  const [row] = await db.execute<{ id: string; to_number: string; purpose: CallRequestPurpose; from_number_id: string | null; fennec_contact_id: string | null }>(sql`
    SELECT id, to_number, purpose, from_number_id, fennec_contact_id FROM call_requests
    WHERE user_id = ${userId} AND agent_session_id = ${agentSessionId} AND state = 'pending' AND expires_at > clock_timestamp()
    ORDER BY created_at LIMIT 1`);
  return row ? { id: row.id, to: row.to_number, purpose: row.purpose, fromNumberId: row.from_number_id, fennecContactId: row.fennec_contact_id } : null;
}

/** The console's dial takes the request: once, by her, while it still waits. Null when it is not there to take. */
export async function claimCallRequest(id: string, userId: string): Promise<PendingCallRequest | null> {
  const [row] = await db.execute<{ id: string; to_number: string; purpose: CallRequestPurpose; from_number_id: string | null; fennec_contact_id: string | null }>(sql`
    UPDATE call_requests SET state = 'dialling' WHERE id = ${id} AND user_id = ${userId} AND state = 'pending' AND expires_at > clock_timestamp()
    RETURNING id, to_number, purpose, from_number_id, fennec_contact_id`);
  return row ? { id: row.id, to: row.to_number, purpose: row.purpose, fromNumberId: row.from_number_id, fennecContactId: row.fennec_contact_id } : null;
}

/** The dial's answer on a taken request: the call it made, or why not. */
export async function settleCallRequest(id: string, outcome: { interactionId: string } | { reason: string }) {
  await db.execute("interactionId" in outcome
    ? sql`UPDATE call_requests SET interaction_id = ${outcome.interactionId}, settled_at = clock_timestamp() WHERE id = ${id} AND state = 'dialling'`
    : sql`UPDATE call_requests SET state = 'refused', reason = ${outcome.reason.slice(0, 200)}, settled_at = clock_timestamp() WHERE id = ${id} AND state = 'dialling'`);
}

/** One of her requests and, once dialled, its call's progress (the console's own read, `outboundState`). Null: not hers. */
export async function callRequestView(id: string, userId: string): Promise<CallRequestView | null> {
  await expireStale(userId);
  const [row] = await db.execute<{ id: string; state: CallRequestState; to_number: string; reason: string | null; interaction_id: string | null;
    created_at: Date; expires_at: Date; placement: string | null; result: string | null; ring_started_at: Date | null; answered_at: Date | null; ended_at: Date | null }>(sql`
    SELECT r.id, r.state, r.to_number, r.reason, r.interaction_id, r.created_at, r.expires_at,
      a.placement, a.result, a.ring_started_at, a.answered_at, COALESCE(a.ended_at, i.closed_at) AS ended_at
    FROM call_requests r
    LEFT JOIN interactions i ON i.id = r.interaction_id
    LEFT JOIN LATERAL (SELECT * FROM outbound_attempts o WHERE o.interaction_id = r.interaction_id ORDER BY o.created_at DESC LIMIT 1) a ON true
    WHERE r.id = ${id} AND r.user_id = ${userId}`);
  if (!row) return null;
  const at = (v: Date | null) => v ? new Date(v).toISOString() : null;
  const call = row.interaction_id ? {
    state: row.ended_at ? "ended" as const : row.answered_at ? "connected" as const
      : row.ring_started_at || row.placement === "placed" || row.placement === "unknown" ? "ringing" as const : "calling" as const,
    result: row.result, answeredAt: at(row.answered_at), endedAt: at(row.ended_at),
  } : null;
  return { requestId: row.id, state: row.state, to: row.to_number, reason: row.reason, interactionId: row.interaction_id, call,
    createdAt: at(row.created_at)!, expiresAt: at(row.expires_at)! };
}
