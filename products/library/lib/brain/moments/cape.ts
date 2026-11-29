/**
 * The phone-call moment (H14), "Phone calls filed": `cape.call.ended` makes a customer call's notes a
 * call page in the client's space, by the listener's own path (lib/brain/listen/), so a phone call is placed, filed,
 * waited on, forgotten and redacted exactly as an Arctic call is. Nothing here places or writes anything.
 *
 * - **Kept as the brain keeps a call.** The event is a hint: it is held as a waiting call (`cape:<call id>`,
 *   lib/brain/listen/cape.ts) and handed to the listener's job, which reads the call from Cape before it files
 *   anything, every time (lib/brain/listen/file.ts). Until it is placed the row holds only what the event says (ids and
 *   facts), which is never rendered: what Cape answers is kept only once the call is filed.
 * - **Never shared with the organisation:** Cape has no such notion, so the call never goes to the space for calls
 *   with no company, and only a call whose other party Fennec files under a client is ever filed.
 * - **Only while it is on, and only what ends while it is on.** A call that ended before the moment was switched on
 *   (or while it was off) is `skipped`, whatever came late; so is one while call notes are off, and nothing of it is
 *   kept. Switching it on files no past call.
 * - **Once.** The inbox keeps an event once; the call's row and its job are keyed by the call; a replay changes
 *   nothing. A call Cape deleted (`withdrawn`) never comes back.
 * - **Withdrawn when Cape deletes it** (`cape.call.deleted`, {@link forgetCapeCall}), whatever the switches say, and
 *   when Cape answers that it no longer has it.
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

/** What the event says of a call, as a call the brain keeps: facts only, read again from Cape before it is filed. */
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
 * Cape deleted a call's recording, transcript and summary, or its wrap-up note (`cape.call.deleted`, its retention or
 * an erasure): what the brain filed of it is forgotten, as an Arctic call's deletion is (lib/brain/listen/forget.ts),
 * **whatever the switches say**: the moment off, call notes off, the event come late. Nothing is kept of a call never heard of. Taken on the
 * request itself, in one transaction, as Arctic's deletion is: the forgetting runs in the delivery lane.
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
