/**
 * What Arctic sends to `/api/suite/arctic` (B2), once the route has verified its signature over the
 * raw body with the pair's secret: the suite's own `meeting.enhanced` and `meeting.deleted` (`@codefox/shared/
 * contracts/events.ts`), the events Fennec already receives, parsed with the shared schemas.
 *
 * - **A meeting shared with the whole organisation,** and one that is not only where an admin chose every call matched
 *   to a company (call notes' `calls` option, H3): a scoped one is refused `not_exportable` otherwise, whatever Arctic
 *   believes it was asked for, and a copy of it Library still holds is withdrawn and forgotten. Its list of viewers is
 *   dropped: a space's readers are not a meeting's viewers, which is what the admin's choice says on screen. It is kept
 *   as not `shared`, and filed only in a company's space.
 * - **Never the transcript.** What is kept is what the page is made of; a transcript or timed lines in the body are
 *   dropped before anything is written.
 * - **Nothing while the listener is off.** With call notes switched off for the organisation, a call is answered
 *   `ignored` and nothing of it is kept, so an install that has not switched it on holds nothing; so is a call with
 *   nobody from outside on it, which has no company, unless it was shared with the organisation and an admin named a
 *   space for calls with no company (`unmatchedSpaceId`). A deletion is always taken: it is how a copy is forgotten.
 * - **In order.** An event older than what is held (Arctic's `emittedAt`) changes nothing, and the same content again
 *   (shared the same way) is answered `duplicate`. A newer one is filed by a job (`library.deliver.brain.listen`), in
 *   the transaction that keeps it, so filing never runs on the request.
 */
import { meetingDeletedSchema, meetingEnhancedSchema, meetingScopeProblem } from "@codefox/shared/contracts/events.ts";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainCalls, organisations, type BrainCallPayload } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { orgSwitch, listenOptions } from "../settings";
import { isCapeCall } from "./cape";

export type ArcticOutcome = "taken" | "duplicate" | "stale" | "ignored" | "forgotten";
export type ArcticRefusal = "invalid_body" | "unknown_org" | "not_exportable";

export type ArcticReceived = { ok: true; outcome: ArcticOutcome } | { ok: false; status: 400 | 403; error: ArcticRefusal };

export const LISTEN_JOB = "library.deliver.brain.listen" as const;
export const FORGET_JOB = "library.deliver.brain.forget" as const;

/**
 * What one filing of a call is keyed by: its content, and (for a call no longer shared with the organisation) that it
 * is not, so the same notes made private are filed again. A shared call's slot is what it was before 0076.
 */
export const callSlot = (hash: string, shared: boolean) => (shared ? hash : `${hash}:not-shared`);

/** What a call's content is keyed by: a later push or read with the same content is the same filing. */
export const hashOf = (p: BrainCallPayload) => createHash("sha256").update(JSON.stringify(p)).digest("hex");

/** What a page is made of, and nothing else of the event. */
function keep(e: ReturnType<typeof meetingEnhancedSchema.parse>): BrainCallPayload {
  return {
    title: e.title,
    startedAt: e.startedAt,
    durationSec: e.durationSec,
    sourceUrl: e.sourceUrl,
    attendees: e.attendees.map((a) => ({ email: a.email.toLowerCase(), name: a.name ?? null, external: a.external })),
    summary: e.summary,
    notes: e.notes ?? null,
  };
}

export async function receiveArctic(db: Db, body: unknown, now = new Date()): Promise<ArcticReceived> {
  const type = (body as { type?: unknown } | null)?.type;
  if (type === "meeting.deleted") {
    const parsed = meetingDeletedSchema.safeParse(body);
    // A `cape:` id is a phone call's (H14, ./cape.ts): Arctic never names one.
    if (!parsed.success || isCapeCall(parsed.data.id)) return { ok: false, status: 400, error: "invalid_body" };
    const e = parsed.data;
    if (!(await orgExists(db, e.orgId))) return { ok: false, status: 403, error: "unknown_org" };
    return db.transaction(async (tx) => {
      const [held] = await tx.select().from(brainCalls).where(and(eq(brainCalls.organisationId, e.orgId), eq(brainCalls.meetingId, e.id))).for("update");
      const at = new Date(e.emittedAt);
      // Never heard of: nothing to forget, and nothing is kept about it.
      if (!held) return { ok: true, outcome: "ignored" as const };
      if (held.emittedAt > at) return { ok: true, outcome: "stale" as const };
      if (held.status === "withdrawn") return { ok: true, outcome: "duplicate" as const };
      await tx
        .update(brainCalls)
        .set({ status: "withdrawn", payload: null, contentHash: null, waitingFor: null, waitingOn: null, emittedAt: at, placeAfter: null, forgetAt: null })
        .where(and(eq(brainCalls.organisationId, e.orgId), eq(brainCalls.meetingId, e.id)));
      await enqueueDelivery(tx, FORGET_JOB, { organisationId: e.orgId, meetingId: e.id, emittedAt: e.emittedAt }, { idempotencyKey: `${FORGET_JOB}:${e.orgId}:${e.id}:${e.emittedAt}` });
      return { ok: true, outcome: "forgotten" as const };
    });
  }

  const parsed = meetingEnhancedSchema.safeParse(body);
  if (!parsed.success || isCapeCall(parsed.data.id)) return { ok: false, status: 400, error: "invalid_body" };
  const e = parsed.data;
  if (meetingScopeProblem(e)) return { ok: false, status: 400, error: "not_exportable" };
  if (!(await orgExists(db, e.orgId))) return { ok: false, status: 403, error: "unknown_org" };
  const listen = await orgSwitch(db, e.orgId, "listen");
  const options = listenOptions(listen.options);
  const shared = e.visibility === undefined || e.visibility === "org";
  if (!shared && options.calls !== "matched") return refuseNotShared(db, e.orgId, e.id, new Date(e.emittedAt));
  const payload = keep(e);
  const hash = hashOf(payload);
  const at = new Date(e.emittedAt);
  return db.transaction(async (tx) => {
    const [held] = await tx.select().from(brainCalls).where(and(eq(brainCalls.organisationId, e.orgId), eq(brainCalls.meetingId, e.id))).for("update");
    if (held && held.emittedAt > at) return { ok: true, outcome: "stale" as const };
    if (held?.status === "withdrawn" && held.emittedAt >= at) return { ok: true, outcome: "stale" as const };
    // Off, or a call with nobody from outside on it and nowhere for it to go: a call it holds already is still kept
    // current (it is on a page), a new one is not taken, so nothing of it is kept.
    const internal = !payload.attendees.some((a) => a.external);
    const nowhere = internal && !(shared && options.unmatchedSpaceId);
    if ((!listen.on || nowhere) && (!held || held.status === "withdrawn")) return { ok: true, outcome: "ignored" as const };
    if (held && held.contentHash === hash && held.shared === shared) return { ok: true, outcome: "duplicate" as const };
    const placed = held?.status === "placed";
    const forgetAt = placed ? null : new Date(now.getTime() + options.waitingDays * 86_400_000);
    const values = { status: placed ? ("placed" as const) : ("waiting" as const), payload, contentHash: hash, shared, emittedAt: at, receivedAt: now, waitingFor: placed ? null : "filing", waitingOn: null, placeAfter: null, forgetAt };
    await tx
      .insert(brainCalls)
      .values({ organisationId: e.orgId, meetingId: e.id, ...values })
      .onConflictDoUpdate({ target: [brainCalls.organisationId, brainCalls.meetingId], set: values });
    await enqueueDelivery(tx, LISTEN_JOB, { organisationId: e.orgId, meetingId: e.id }, { idempotencyKey: `${LISTEN_JOB}:${e.orgId}:${e.id}:${callSlot(hash, shared)}` });
    return { ok: true, outcome: "taken" as const };
  });
}

/**
 * A push of a call not shared with the organisation while the admin asks for shared calls only (H3): refused, and a
 * copy Library still holds of that call (a shared one made private while Arctic still believed it was asked for every
 * matched call) is withdrawn and forgotten exactly as a deletion is, answered `forgotten`, so Arctic's stale belief
 * can never leave a private call readable here. With nothing held, it is `not_exportable` as before.
 */
async function refuseNotShared(db: Db, organisationId: string, meetingId: string, at: Date): Promise<ArcticReceived> {
  return db.transaction(async (tx) => {
    const [held] = await tx.select().from(brainCalls).where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId))).for("update");
    if (!held || held.status === "withdrawn") return { ok: false, status: 400, error: "not_exportable" } as const;
    if (held.emittedAt > at) return { ok: true, outcome: "stale" } as const;
    await tx
      .update(brainCalls)
      .set({ status: "withdrawn", payload: null, contentHash: null, waitingFor: null, waitingOn: null, emittedAt: at, placeAfter: null, forgetAt: null })
      .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId)));
    const emittedAt = at.toISOString();
    await enqueueDelivery(tx, FORGET_JOB, { organisationId, meetingId, emittedAt }, { idempotencyKey: `${FORGET_JOB}:${organisationId}:${meetingId}:${emittedAt}` });
    return { ok: true, outcome: "forgotten" } as const;
  });
}

/**
 * A call the brain holds is withdrawn: its row keeps nothing and stays `withdrawn`, so nothing brings it back, and the
 * forgetting job takes what it filed (./forget.ts), whatever the switches say. In the caller's transaction, holding the
 * row. Answers false when there was nothing to withdraw (never held, or withdrawn already).
 */
export async function withdrawCall(tx: DbOrTx, organisationId: string, meetingId: string, at: Date): Promise<boolean> {
  const [held] = await tx.select({ status: brainCalls.status }).from(brainCalls).where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId))).for("update");
  if (!held || held.status === "withdrawn") return false;
  await tx
    .update(brainCalls)
    .set({ status: "withdrawn", payload: null, contentHash: null, waitingFor: null, waitingOn: null, emittedAt: at, placeAfter: null, forgetAt: null })
    .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, meetingId)));
  const emittedAt = at.toISOString();
  await enqueueDelivery(tx, FORGET_JOB, { organisationId, meetingId, emittedAt }, { idempotencyKey: `${FORGET_JOB}:${organisationId}:${meetingId}:${emittedAt}` });
  return true;
}

async function orgExists(db: Db, organisationId: string): Promise<boolean> {
  const [org] = await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, organisationId));
  return !!org;
}
