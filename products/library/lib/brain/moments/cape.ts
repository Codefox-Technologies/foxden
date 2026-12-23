/**
 * `cape.call.ended` files a customer call's notes by the listener's own path.
 * - The event is a hint: the job reads the call from Cape before it files anything, and until then the row
 * holds only the event's facts.
 * - Never shared with the organisation, so only a call Fennec files under a client is ever filed.
 * - A call that ended before the moment was switched on, or while call notes are off, is `skipped` and
 * nothing of it is kept.
 * - The row and the job are keyed by the call, so a replay changes nothing. A call Cape deleted never
 * comes back.
 */
import type { SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { and, eq, sql } from "drizzle-orm";
import { capePeer, env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainCalls, brainMomentOn, type BrainCallPayload } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { IdentityDeps } from "../identity";
import { capeMeetingId } from "../listen/cape";
import { hashOf, LISTEN_JOB, withdrawCall } from "../listen/receive";
import { listenOptions, orgSwitch } from "../settings";
import type { InboxRow, MomentResult } from "./dispatch";

/** Facts only: the call is read again from Cape before it is filed. */
function fromEvent(row: InboxRow): BrainCallPayload {
  const d = row.data as { direction?: unknown; startedAt?: unknown; durationSec?: unknown; fennecContactId?: unknown };
  const direction = d.direction === "outbound" ? "outbound" : "inbound";
  return {
    title: direction === "inbound" ? "Inbound phone call" : "Outbound phone call",
    startedAt: typeof d.startedAt === "string" ? d.startedAt : row.occurredAt.toISOString(),
    durationSec: typeof d.durationSec === "number" ? d.durationSec : 0,
    sourceUrl: null,
    attendees: [],
    summary: null,
    notes: null,
    phone: { direction, contactId: typeof d.fennecContactId === "string" ? d.fennecContactId : null, outcome: null, summary: [], followUp: null, note: null },
  };
}

/** Since when the moment has been on in the organisation, or null while it is off. */
async function onSince(db: DbOrTx, organisationId: string): Promise<Date | null> {
  const [row] = await db.select({ at: brainMomentOn.onSince }).from(brainMomentOn).where(and(eq(brainMomentOn.organisationId, organisationId), eq(brainMomentOn.moment, "cape-calls")));
  return row?.at ?? null;
}

export async function takeCapeCall(db: Db, row: InboxRow, deps: IdentityDeps = {}): Promise<MomentResult> {
  const callId = row.subject.callId;
  if (!callId) return { status: "no-place", result: "no-call" };
  if (!capePeer(deps.env ?? env())) return { status: "skipped", result: "cape-not-paired" };
  const since = await onSince(db, row.organisationId);
  if (!since) return { status: "skipped", result: "switched-off" };
  if (row.occurredAt <= since) return { status: "skipped", result: "ended-before-on" };
  const listen = await orgSwitch(db, row.organisationId, "listen");
  if (!listen.on) return { status: "skipped", result: "call-notes-off" };
  const meetingId = capeMeetingId(callId);
  const now = new Date();
  return db.transaction(async (tx) => {
    const [held] = await tx.select({ status: brainCalls.status }).from(brainCalls).where(and(eq(brainCalls.organisationId, row.organisationId), eq(brainCalls.meetingId, meetingId))).for("update");
    if (held?.status === "withdrawn") return { status: "skipped", result: "withdrawn", detail: { callId } };
    if (!held) {
      const payload = fromEvent(row);
      await tx
        .insert(brainCalls)
        .values({ organisationId: row.organisationId, meetingId, status: "waiting", payload, contentHash: hashOf(payload), shared: false, emittedAt: row.occurredAt, receivedAt: now, waitingFor: "filing", forgetAt: new Date(now.getTime() + listenOptions(listen.options).waitingDays * 86_400_000) })
        .onConflictDoNothing();
    }
    await enqueueDelivery(tx, LISTEN_JOB, { organisationId: row.organisationId, meetingId }, { idempotencyKey: `${LISTEN_JOB}:${row.organisationId}:${meetingId}:ended:${row.eventId}` });
    return { status: "done", result: "taken", detail: { callId } };
  });
}

/**
 * Taken whatever the switches say, on the request itself, in one transaction; the forgetting runs in the
 * delivery lane. Nothing is kept of a call never heard of.
 */
export async function forgetCapeCall(db: Db, organisationId: string, event: SuiteEvent): Promise<{ outcome: "taken" | "duplicate" | "ignored"; why?: "not-held" }> {
  const callId = event.subject.callId;
  if (!callId) return { outcome: "ignored", why: "not-held" };
  const meetingId = capeMeetingId(callId);
  const [held] = await db.select({ status: brainCalls.status }).from(brainCalls).where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId)));
  if (!held) return { outcome: "ignored", why: "not-held" };
  // A deletion is final, whatever order it comes in: no later read of the call can make it stale.
  const done = await db.transaction((tx) => withdrawCall(tx, organisationId, meetingId, new Date(event.occurredAt)));
  return { outcome: done ? "taken" : "duplicate" };
}

/** Whether any organisation here holds a phone call it has not let go of: Admin is then asked for Cape's deletions. */
export async function capeCallsHeld(db: DbOrTx): Promise<boolean> {
  const [row] = await db.select({ one: sql<number>`1` }).from(brainCalls).where(and(sql`${brainCalls.meetingId} LIKE 'cape:%'`, sql`${brainCalls.status} <> 'withdrawn'`)).limit(1);
  return !!row;
}
