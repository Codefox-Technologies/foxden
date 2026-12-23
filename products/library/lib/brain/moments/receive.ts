/**
 * Keeps a suite event for the moment that hears it and queues it; nothing acts on the request. The route
 * has already verified it.
 * - One for an organisation not here is kept nowhere. Fennec names no tenant, so its events count only
 * when this install has exactly one organisation.
 * - One for a moment that is off is kept nowhere.
 * - Kept once by (product, event id), and queued in the transaction that keeps it.
 * - A deletion (`cape.call.deleted`) is always taken.
 * Each answer is a 2xx: a refusal would only make Admin retry it for a day.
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

async function routeOrg(db: DbOrTx, orgId: string | null): Promise<{ ok: true; organisationId: string } | { ok: false; why: "unknown-org" | "no-org" }> {
  if (orgId) {
    const [org] = await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, orgId));
    return org ? { ok: true, organisationId: org.id } : { ok: false, why: "unknown-org" };
  }
  const orgs = await db.select({ id: organisations.id }).from(organisations).limit(2);
  return orgs.length === 1 ? { ok: true, organisationId: orgs[0]!.id } : { ok: false, why: "no-org" };
}

export async function momentOn(db: DbOrTx, organisationId: string, moment: MomentId): Promise<boolean> {
  const part = await orgSwitch(db, organisationId, "moments");
  return part.on && momentOptions(part.options)[moment];
}

/**
 * The later of the organisation's switch and, where its managers chose, the space's. Null while it is off
 * in either. A moment acts only on what happened after it.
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
  // A deletion is taken whatever the switches say: it is how a copy is forgotten, and no moment's switch holds it.
  if (event.type === "cape.call.deleted") {
    const org = await routeOrg(db, event.orgId);
    return org.ok ? forgetCapeCall(db, org.organisationId, event) : { outcome: "ignored", why: org.why };
  }
  const moment = momentFor(event.type);
  // Library's own events (0104) go out to Admin's destinations; none is a moment of its own brain. Nor is Culpeo's or Pampas'.
  const product = event.product;
  if (!moment || product === "library" || product === "culpeo" || product === "pampas") return { outcome: "ignored", why: "no-moment" };
  if (product === "growth") return { outcome: "ignored", why: "no-moment" };
  if (product === "sechura") return { outcome: "ignored", why: "no-moment" };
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
 * For events parked for want of something an admin has now put right. Each gets a fresh job. Answers how
 * many.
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
