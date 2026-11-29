/**
 * A suite event Admin delivered to `/api/suite/events` (H11), once the route has verified its
 * signature over the raw body and the shared contract has read it (`validateSuiteEvent`): kept once, for the moment
 * that hears it, in the organisation it names, and handed to the delivery lane. Nothing acts on the request.
 *
 * - **Only an organisation here.** An event names the producer's tenant (`org_<domain>` for Corsac and Arctic, as
 *   every Library pair does). One for an organisation this Library does not hold is answered and kept nowhere. Fennec
 *   has no tenancy and names none: its events are this install's only when it has exactly one organisation, else
 *   nobody's, since nothing says whose they are.
 * - **Only a moment that is on.** An event no moment hears, or one for a moment switched off in its organisation, is
 *   answered and kept nowhere, so a Library whose admins chose nothing holds nothing.
 * - **Once.** Kept by (product, event id), the producer's own id, so a retried, duplicated or replayed delivery acts
 *   once, and queued by a job keyed the same way, in the transaction that keeps it.
 *
 * - **A deletion is always taken** (`cape.call.deleted`, H14): it forgets what a moment filed, whatever is switched on,
 *   and keeps nothing of a call never heard of (./cape.ts).
 *
 * Each answer is a 2xx: a refusal would only make Admin retry it for a day, and none of these will change by retrying.
 */
import type { SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { and, eq } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainMomentOn, brainSpaceSettings, organisations, suiteEventInbox } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { orgSwitch } from "../settings";
import { forgetCapeCall } from "./cape";
import { momentFor, momentOptions, type MomentId } from "./registry";

export const MOMENT_JOB = "library.deliver.brain.moment" as const;

export type SuiteEventOutcome = "taken" | "duplicate" | "ignored";
export type IgnoredWhy = "no-moment" | "unknown-org" | "no-org" | "off" | "not-held";

/** The organisation an event acts in, or why none. */
export async function routeOrg(db: DbOrTx, orgId: string | null): Promise<{ ok: true; organisationId: string } | { ok: false; why: "unknown-org" | "no-org" }> {
  if (orgId) {
    const [org] = await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, orgId));
    return org ? { ok: true, organisationId: org.id } : { ok: false, why: "unknown-org" };
  }
  const orgs = await db.select({ id: organisations.id }).from(organisations).limit(2);
  return orgs.length === 1 ? { ok: true, organisationId: orgs[0]!.id } : { ok: false, why: "no-org" };
}

/** Whether a moment is on in the organisation: the part's switch and the moment's own, which an admin sets. */
export async function momentOn(db: DbOrTx, organisationId: string, moment: MomentId): Promise<boolean> {
  const part = await orgSwitch(db, organisationId, "moments");
  return part.on && momentOptions(part.options)[moment];
}

/**
 * Since when a moment has been on for the organisation and, where its managers chose, the space: the later of the
 * two. Null while it is off in either. A moment acts only on what happened after it.
 */
export async function momentOnSince(db: DbOrTx, organisationId: string, moment: MomentId, spaceId: string | null): Promise<Date | null> {
  const [org] = await db.select({ at: brainMomentOn.onSince }).from(brainMomentOn).where(and(eq(brainMomentOn.organisationId, organisationId), eq(brainMomentOn.moment, moment)));
  if (!org) return null;
  if (!spaceId) return org.at;
  const [space] = await db.select({ enabled: brainSpaceSettings.enabled, at: brainSpaceSettings.updatedAt }).from(brainSpaceSettings).where(and(eq(brainSpaceSettings.spaceId, spaceId), eq(brainSpaceSettings.capability, "moments")));
  if (space && !space.enabled) return null;
  return space && space.at > org.at ? space.at : org.at;
}

export async function receiveSuiteEvent(db: Db, event: SuiteEvent): Promise<{ outcome: SuiteEventOutcome; why?: IgnoredWhy }> {
  // A deletion is taken whatever the switches say (H14): it is how a copy is forgotten, and no moment's switch holds it.
  if (event.type === "cape.call.deleted") {
    const org = await routeOrg(db, event.orgId);
    return org.ok ? forgetCapeCall(db, org.organisationId, event) : { outcome: "ignored", why: org.why };
  }
  const moment = momentFor(event.type);
  // Library's own events (0104) go out to Admin's destinations; none is a moment of its own brain.
  const product = event.product;
  if (!moment || product === "library") return { outcome: "ignored", why: "no-moment" };
  const org = await routeOrg(db, event.orgId);
  if (!org.ok) return { outcome: "ignored", why: org.why };
  if (!(await momentOn(db, org.organisationId, moment))) return { outcome: "ignored", why: "off" };
  return db.transaction(async (tx) => {
    const kept = await tx
      .insert(suiteEventInbox)
      .values({
        product,
        eventId: event.id,
        organisationId: org.organisationId,
        moment,
        type: event.type,
        occurredAt: new Date(event.occurredAt),
        subject: event.subject,
        data: event.data,
      })
      .onConflictDoNothing()
      .returning({ eventId: suiteEventInbox.eventId });
    if (!kept.length) return { outcome: "duplicate" as const };
    await enqueueDelivery(tx, MOMENT_JOB, { product: event.product, eventId: event.id }, { idempotencyKey: `${MOMENT_JOB}:${event.product}:${event.id}` });
    return { outcome: "taken" as const };
  });
}

/**
 * Events parked for want of something an admin has now put right (an agent named, H11 review): queued again, each
 * under a fresh job, so what waited is handled within minutes rather than never. Answers how many.
 */
export async function requeueParked(tx: DbOrTx, organisationId: string, at: Date): Promise<number> {
  const rows = await tx
    .update(suiteEventInbox)
    .set({ status: "queued", result: null, detail: null, finishedAt: null })
    .where(and(eq(suiteEventInbox.organisationId, organisationId), eq(suiteEventInbox.status, "parked")))
    .returning({ product: suiteEventInbox.product, eventId: suiteEventInbox.eventId });
  for (const r of rows) await enqueueDelivery(tx, MOMENT_JOB, { product: r.product, eventId: r.eventId }, { idempotencyKey: `${MOMENT_JOB}:${r.product}:${r.eventId}:again:${at.toISOString()}` });
  return rows.length;
}
